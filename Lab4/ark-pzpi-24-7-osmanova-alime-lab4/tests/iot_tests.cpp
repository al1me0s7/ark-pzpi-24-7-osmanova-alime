#include <cassert>
#include <cmath>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

#include "pillbox_controller.hpp"

using namespace doseguard;

namespace {

constexpr const char* TEST_CA_PEM =
    "-----BEGIN CERTIFICATE-----\n"
    "MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAw\n"
    "-----END CERTIFICATE-----\n";

void testWeightStabilizationAndHandTouchFiltering() {
  WeightStabilizer stab;
  stab.setBaseline(50.00);

  // Unstable hand contact readings (large spread > 0.05 g) must NOT stabilize
  assert(!stab.pushSample(58.20).stabilized);
  assert(!stab.pushSample(47.10).stabilized);
  assert(!stab.pushSample(53.40).stabilized);
  assert(!stab.pushSample(49.50).stabilized);
  const auto noisy = stab.pushSample(51.80);
  assert(!noisy.stabilized);
  assert(noisy.spreadGrams > limits::STABILIZATION_MAX_SPREAD_GRAMS);

  // After lid closure, readings settle at ~49.48 g (-0.52 g tablet removed)
  stab.resetWindow();
  stab.pushSample(49.49);
  stab.pushSample(49.47);
  stab.pushSample(49.48);
  stab.pushSample(49.48);
  const auto settled = stab.pushSample(49.48);
  assert(settled.stabilized);
  assert(settled.spreadGrams <= limits::STABILIZATION_MAX_SPREAD_GRAMS);
  assert(std::fabs(settled.deltaFromBaselineGrams - (-0.52)) < 0.01);
  assert(settled.significantRemovalDetected);

  // Ultra-light tablet (< 0.10 g threshold) stabilizes without triggering significantRemovalDetected
  stab.setBaseline(50.00);
  for (int i = 0; i < 4; ++i) {
    stab.pushSample(49.95);
  }
  const auto tiny = stab.pushSample(49.95);
  assert(tiny.stabilized);
  assert(!tiny.significantRemovalDetected);

  std::cout << "[PASS] testWeightStabilizationAndHandTouchFiltering\n";
}

void testLocalScheduleIdempotency() {
  PillboxController ctrl;
  ctrl.tlsConfig().rootCaPem = TEST_CA_PEM;
  ctrl.setWifiConnected(true);
  ctrl.configureSlot("A1", "comp-a1", "Vitamin D3", 10.0);

  LocalSchedule sched;
  sched.scheduleId.assign("sched-1");
  sched.compartmentId.assign("comp-a1");
  sched.patientId.assign("pat-1");
  sched.slotCode.assign("A1");
  sched.hourUtc = 8;
  sched.minuteUtc = 0;
  assert(ctrl.addSchedule(sched));

  std::vector<TelemetryEvent> sent;
  ctrl.setTransport([&](const TelemetryEvent& e) {
    sent.push_back(e);
    return true;
  });

  // First evaluation at 08:00 UTC triggers once with Lab 3-unified key and illuminates A1 LED
  assert(ctrl.evaluateLocalSchedule(2026, 12, 15, 8, 0) == 1);
  assert(sent.size() == 1);
  assert(sent[0].kind == EventKind::SCHEDULE_TRIGGERED);
  assert(sent[0].idempotencyKey.equals("sched-1:A1:2026-12-15T08:00"));
  assert(ctrl.findSlot("A1")->ledActive);

  // Repeated evaluations within the same minute must produce 0 duplicates
  assert(ctrl.evaluateLocalSchedule(2026, 12, 15, 8, 0) == 0);
  assert(ctrl.evaluateLocalSchedule(2026, 12, 15, 8, 0) == 0);
  assert(sent.size() == 1);

  // Next day at 08:00 UTC triggers with a new date key
  assert(ctrl.evaluateLocalSchedule(2026, 12, 16, 8, 0) == 1);
  assert(sent.size() == 2);
  assert(sent[1].idempotencyKey.equals("sched-1:A1:2026-12-16T08:00"));

  std::cout << "[PASS] testLocalScheduleIdempotency\n";
}

void testSeparatedHardwareAndFallingEdgeConfirmation() {
  PillboxController ctrl;
  ctrl.tlsConfig().rootCaPem = TEST_CA_PEM;
  ctrl.setWifiConnected(true);
  ctrl.configureSlot("A1", "comp-a1", "Magnesium B6", 12.4);

  std::vector<TelemetryEvent> sent;
  ctrl.setTransport([&](const TelemetryEvent& e) {
    sent.push_back(e);
    return true;
  });

  // Open compartment A1 and remove 0.45 g tablet -> MASS_REMOVED_UNCONFIRMED (NOT MANUAL_CONFIRMED)
  ctrl.onCompartmentOpened("A1", 20.00);
  StabilizationResult stab;
  for (int i = 0; i < 5; ++i) {
    stab = ctrl.stabilizer().pushSample(19.55);
  }
  assert(ctrl.onCompartmentClosedWithStabilizedMass("A1", stab, "2026-12-15T08:02:00.000Z"));
  assert(sent.size() == 1);
  assert(sent[0].kind == EventKind::MASS_REMOVED_UNCONFIRMED);
  assert(std::fabs(sent[0].massDeltaGrams - (-0.45)) < 0.01);

  // Button idle HIGH -> no trigger
  assert(!ctrl.onConfirmButtonSample(true, 100, "2026-12-15T08:02:10.000Z"));
  // Falling edge HIGH -> LOW -> triggers MANUAL_CONFIRMED
  assert(ctrl.onConfirmButtonSample(false, 200, "2026-12-15T08:02:15.000Z"));
  // Held LOW -> must NOT re-trigger
  assert(!ctrl.onConfirmButtonSample(false, 260, "2026-12-15T08:02:16.000Z"));
  // Rising edge LOW -> HIGH -> must NOT trigger
  assert(!ctrl.onConfirmButtonSample(true, 300, "2026-12-15T08:02:17.000Z"));
  // Bounce within debounce window (< 50 ms) -> ignored
  assert(!ctrl.onConfirmButtonSample(false, 220, "2026-12-15T08:02:17.020Z"));

  assert(sent.size() == 2);
  assert(sent[1].kind == EventKind::MANUAL_CONFIRMED);
  assert(sent[1].confirmationSource.equals("BUTTON"));

  std::cout << "[PASS] testSeparatedHardwareAndFallingEdgeConfirmation\n";
}

void testOfflineBufferIdleResendAndStopFlush() {
  PillboxController ctrl;
  ctrl.tlsConfig().rootCaPem = TEST_CA_PEM;
  ctrl.configureSlot("A1", "comp-a1", "Vitamin D3", 10.0);

  std::vector<TelemetryEvent> delivered;
  ctrl.setTransport([&](const TelemetryEvent& e) {
    delivered.push_back(e);
    return true;
  });

  // Wi-Fi offline: events are buffered locally
  ctrl.setWifiConnected(false);
  ctrl.onCompartmentOpened("A1", 15.0);
  StabilizationResult stab;
  for (int i = 0; i < 5; ++i) {
    stab = ctrl.stabilizer().pushSample(14.5);
  }
  assert(ctrl.onCompartmentClosedWithStabilizedMass("A1", stab, "2026-12-15T09:00:00.000Z"));
  assert(ctrl.onConfirmButtonSample(false, 500, "2026-12-15T09:00:10.000Z"));
  assert(delivered.empty());
  assert(ctrl.pendingOfflineCount() == 2);

  // Background Wi-Fi reconnect triggers on interval, then idle resend flushes queue
  bool reconnectCalled = false;
  ctrl.tickMaintenance(limits::WIFI_RECONNECT_INTERVAL_MS + 100, [&]() {
    reconnectCalled = true;
    return true;
  });
  assert(reconnectCalled);
  assert(ctrl.isWifiConnected());

  const std::size_t flushedIdle = ctrl.tickMaintenance(
      limits::WIFI_RECONNECT_INTERVAL_MS + limits::IDLE_RESEND_INTERVAL_MS + 200,
      nullptr);
  assert(flushedIdle == 2);
  assert(ctrl.pendingOfflineCount() == 0);
  assert(delivered.size() == 2);

  // Enqueue another event while offline, reconnect, and verify STOP command forces immediate flush
  ctrl.setWifiConnected(false);
  ctrl.onConfirmButtonSample(true, 10000, "2026-12-15T09:05:00.000Z");
  ctrl.onConfirmButtonSample(false, 10200, "2026-12-15T09:05:01.000Z");
  assert(ctrl.pendingOfflineCount() == 1);

  ctrl.setWifiConnected(true);
  ctrl.commandQueue().push(parseCliCommand("STOP"));
  ctrl.processPendingCommands(14.5);
  assert(ctrl.isSessionStopped());
  assert(ctrl.pendingOfflineCount() == 0);
  assert(delivered.size() == 3);

  std::cout << "[PASS] testOfflineBufferIdleResendAndStopFlush\n";
}

void testThreadSafeBleCommandQueue() {
  PillboxController ctrl;
  ctrl.configureSlot("A1", "comp-a1", "Initial", 10.0);

  // Push commands from a separate producer thread (simulating BLE GATT callback)
  std::thread bleThread([&]() {
    assert(ctrl.commandQueue().push(parseCliCommand("SET_SLOT A1 Omega-3")));
    assert(ctrl.commandQueue().push(parseCliCommand("TARE")));
    assert(ctrl.commandQueue().push(parseCliCommand("STATUS")));
  });
  bleThread.join();

  assert(ctrl.commandQueue().size() == 3);
  const std::size_t processed = ctrl.processPendingCommands(11.25);
  assert(processed == 3);
  assert(ctrl.commandQueue().size() == 0);
  assert(ctrl.findSlot("A1")->medicationName.equals("Omega-3"));
  assert(std::fabs(ctrl.stabilizer().baseline() - 11.25) < 0.001);

  std::cout << "[PASS] testThreadSafeBleCommandQueue\n";
}

void testTlsValidationAndLab3JsonContract() {
  // TLS requires CA PEM by default and supports JWT Bearer token
  TlsConfig cfg;
  assert(!cfg.isValid());
  assert(!cfg.hasAuthToken());

  cfg.rootCaPem = TEST_CA_PEM;
  cfg.bearerToken.assign("jwt-token-lab3");
  assert(cfg.isValid());
  assert(cfg.hasAuthToken());

  // Extract server-generated event UUID from POST /intake-events/schedule response
  char extractedId[limits::MAX_TEXT_LEN] = {};
  const std::string serverResp = "{\"event\":{\"id\":\"evt-uuid-9876\",\"status\":\"SCHEDULED\"},\"deduplicated\":false}";
  assert(JsonContractSerializer::extractServerEventId(serverResp, extractedId, sizeof(extractedId)));
  assert(std::string(extractedId) == "evt-uuid-9876");

  // HTTP rejected unless allowInsecureTestbed is explicitly true
  TlsConfig httpCfg;
  httpCfg.apiBaseUrl.assign("http://localhost:3000/api/v1");
  assert(!httpCfg.isValid());
  httpCfg.allowInsecureTestbed = true;
  assert(httpCfg.isValid());

  // Verify JSON contracts match Lab 3 server DTOs
  TelemetryEvent schedEvt;
  schedEvt.scheduleId.assign("s1");
  schedEvt.compartmentId.assign("c1");
  schedEvt.patientId.assign("p1");
  schedEvt.slotCode.assign("A1");
  schedEvt.timestampIso.assign("2026-12-15T08:00:00.000Z");
  const std::string schedJson = JsonContractSerializer::toSchedulePayload(schedEvt);
  assert(schedJson.find("\"scheduleId\":\"s1\"") != std::string::npos);
  assert(schedJson.find("\"slotCode\":\"A1\"") != std::string::npos);
  assert(schedJson.find("\"scheduledForUtc\":\"2026-12-15T08:00:00.000Z\"") != std::string::npos);

  TelemetryEvent telEvt;
  telEvt.timestampIso.assign("2026-12-15T08:02:00.000Z");
  telEvt.hasMassDelta = true;
  telEvt.massDeltaGrams = -0.52;
  const std::string telJson = JsonContractSerializer::toTelemetryPayload(telEvt);
  assert(telJson == "{\"deviceOpenedAt\":\"2026-12-15T08:02:00.000Z\",\"massDeltaGrams\":-0.52}");

  TelemetryEvent confEvt;
  confEvt.timestampIso.assign("2026-12-15T08:02:45.000Z");
  confEvt.confirmationSource.assign("BUTTON");
  const std::string confJson = JsonContractSerializer::toConfirmPayload(confEvt);
  assert(confJson == "{\"confirmedAt\":\"2026-12-15T08:02:45.000Z\",\"source\":\"BUTTON\"}");

  std::cout << "[PASS] testTlsValidationAndLab3JsonContract\n";
}

} // namespace

int main() {
  testWeightStabilizationAndHandTouchFiltering();
  testLocalScheduleIdempotency();
  testSeparatedHardwareAndFallingEdgeConfirmation();
  testOfflineBufferIdleResendAndStopFlush();
  testThreadSafeBleCommandQueue();
  testTlsValidationAndLab3JsonContract();
  std::cout << "=== All 6 DoseGuard Lab 4 IoT test suites passed ===\n";
  return 0;
}
