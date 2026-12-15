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

void testWeightStabilizationAndTimeoutFallback() {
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
  assert(std::fabs(settled.deltaFromBaselineGrams - (-0.52)) < 0.01);
  assert(settled.significantRemovalDetected);

  // Stabilization timeout falls back to DEVICE_OPENED without mass delta
  PillboxController ctrl;
  ctrl.tlsConfig().rootCaPem = TEST_CA_PEM;
  ctrl.setWifiConnected(true);
  ctrl.configureSlot("A1", "comp-a1", "Vitamin D3", 10.0);
  std::vector<TelemetryEvent> sent;
  ctrl.setTransport([&](const TelemetryEvent& e) {
    sent.push_back(e);
    return TransportOutcome::OK;
  });
  ctrl.beginStabilization("A1", 1000);
  assert(!ctrl.checkStabilizationTimeout("A1", 5000, "2026-12-15T08:01:00.000Z"));
  assert(ctrl.checkStabilizationTimeout("A1", 1000 + limits::STABILIZATION_TIMEOUT_MS, "2026-12-15T08:01:10.000Z"));
  assert(sent.size() == 1);
  assert(sent[0].kind == EventKind::DEVICE_OPENED);
  assert(!sent[0].hasMassDelta);

  std::cout << "[PASS] testWeightStabilizationAndTimeoutFallback\n";
}

void testLocalScheduleIdempotencyAndDaysMask() {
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
  sched.daysOfWeekMask = 0b0000001; // Monday only (dayOfWeek=1)
  assert(ctrl.addSchedule(sched));

  std::vector<TelemetryEvent> sent;
  ctrl.setTransport([&](const TelemetryEvent& e) {
    sent.push_back(e);
    return TransportOutcome::OK;
  });

  // Tuesday (dayOfWeek=2) must NOT trigger Monday-only schedule
  assert(ctrl.evaluateLocalSchedule(2026, 12, 15, 8, 0, 2) == 0);
  assert(sent.empty());

  // Monday (dayOfWeek=1) triggers once with Lab 3-unified key and illuminates A1 LED
  assert(ctrl.evaluateLocalSchedule(2026, 12, 14, 8, 0, 1) == 1);
  assert(sent.size() == 1);
  assert(sent[0].idempotencyKey.equals("sched-1:A1:2026-12-14T08:00"));
  assert(ctrl.findSlot("A1")->ledActive);

  // Repeated evaluation within same minute produces 0 duplicates
  assert(ctrl.evaluateLocalSchedule(2026, 12, 14, 8, 0, 1) == 0);
  assert(sent.size() == 1);

  std::cout << "[PASS] testLocalScheduleIdempotencyAndDaysMask\n";
}

void testPerSlotEventIdAndFallingEdgeConfirmation() {
  PillboxController ctrl;
  ctrl.tlsConfig().rootCaPem = TEST_CA_PEM;
  ctrl.setWifiConnected(true);
  ctrl.configureSlot("A1", "comp-a1", "Vitamin D3", 10.0);
  ctrl.configureSlot("A2", "comp-a2", "Magnesium B6", 12.4);

  // Independent per-slot server eventIds must not overwrite each other
  ctrl.setSlotActiveEventId("A1", "evt-uuid-a1");
  ctrl.setSlotActiveEventId("A2", "evt-uuid-a2");
  assert(std::string(ctrl.slotActiveEventId("A1")) == "evt-uuid-a1");
  assert(std::string(ctrl.slotActiveEventId("A2")) == "evt-uuid-a2");

  std::vector<TelemetryEvent> sent;
  ctrl.setTransport([&](const TelemetryEvent& e) {
    sent.push_back(e);
    return TransportOutcome::OK;
  });

  // Opening compartment A1 extinguishes A1 LED and records baseline
  ctrl.findSlotMut("A1")->ledActive = true;
  ctrl.onCompartmentOpened("A1", 20.00);
  assert(!ctrl.findSlot("A1")->ledActive);

  StabilizationResult stab;
  for (int i = 0; i < 5; ++i) {
    stab = ctrl.stabilizer().pushSample(19.55);
  }
  assert(ctrl.onCompartmentClosedWithStabilizedMass("A1", stab, "2026-12-15T08:02:00.000Z"));
  assert(sent.size() == 1);
  assert(sent[0].kind == EventKind::MASS_REMOVED_UNCONFIRMED);
  assert(sent[0].eventId.equals("evt-uuid-a1"));

  // Falling edge HIGH -> LOW triggers MANUAL_CONFIRMED; held LOW and rising edge ignored
  assert(!ctrl.onConfirmButtonSample(true, 100, "2026-12-15T08:02:10.000Z"));
  assert(ctrl.onConfirmButtonSample(false, 200, "2026-12-15T08:02:15.000Z"));
  assert(!ctrl.onConfirmButtonSample(false, 260, "2026-12-15T08:02:16.000Z"));
  assert(!ctrl.onConfirmButtonSample(true, 300, "2026-12-15T08:02:17.000Z"));

  assert(sent.size() == 2);
  assert(sent[1].kind == EventKind::MANUAL_CONFIRMED);
  assert(sent[1].eventId.equals("evt-uuid-a1"));

  std::cout << "[PASS] testPerSlotEventIdAndFallingEdgeConfirmation\n";
}

void testOfflineBufferHttpClassificationAndStopFlush() {
  PillboxController ctrl;
  ctrl.tlsConfig().rootCaPem = TEST_CA_PEM;
  ctrl.configureSlot("A1", "comp-a1", "Vitamin D3", 10.0);

  // Verify HTTP status classification (400 is permanent, 429/503 are retryable)
  assert(classifyHttpStatus(201) == TransportOutcome::OK);
  assert(classifyHttpStatus(400) == TransportOutcome::PERMANENT_CLIENT_ERROR);
  assert(classifyHttpStatus(429) == TransportOutcome::RETRYABLE_ERROR);
  assert(classifyHttpStatus(503) == TransportOutcome::RETRYABLE_ERROR);

  std::vector<TelemetryEvent> delivered;
  ctrl.setTransport([&](const TelemetryEvent& e) {
    if (e.kind == EventKind::SCHEDULE_TRIGGERED) {
      ctrl.setSlotActiveEventId(e.slotCode.data, "evt-from-offline-sync");
    }
    delivered.push_back(e);
    return TransportOutcome::OK;
  });

  // While offline: schedule + confirm are buffered; on reconnect schedule resolves slot eventId for confirm!
  ctrl.setWifiConnected(false);
  LocalSchedule sc;
  sc.scheduleId.assign("sched-1");
  sc.compartmentId.assign("comp-a1");
  sc.patientId.assign("pat-1");
  sc.slotCode.assign("A1");
  sc.hourUtc = 9;
  sc.minuteUtc = 0;
  ctrl.addSchedule(sc);

  assert(ctrl.evaluateLocalSchedule(2026, 12, 15, 9, 0, 2) == 1);
  ctrl.onCompartmentOpened("A1", 15.0);
  assert(ctrl.onConfirmButtonSample(false, 500, "2026-12-15T09:00:10.000Z"));
  assert(ctrl.pendingOfflineCount() == 2);

  // Reconnect and STOP command forces immediate flush with resolved eventId
  ctrl.setWifiConnected(true);
  ctrl.commandQueue().push(parseCliCommand("STOP"));
  ctrl.processPendingCommands(15.0);
  assert(ctrl.isSessionStopped());
  assert(ctrl.pendingOfflineCount() == 0);
  assert(delivered.size() == 2);
  assert(delivered[1].eventId.equals("evt-from-offline-sync"));

  // Permanent 4xx error is NOT re-queued infinitely
  ctrl.resumeSession();
  ctrl.setTransport([](const TelemetryEvent&) { return TransportOutcome::PERMANENT_CLIENT_ERROR; });
  assert(!ctrl.onConfirmButtonSample(true, 1000, "2026-12-15T09:05:00.000Z"));
  assert(ctrl.onConfirmButtonSample(false, 1200, "2026-12-15T09:05:01.000Z"));
  assert(ctrl.pendingOfflineCount() == 0);

  std::cout << "[PASS] testOfflineBufferHttpClassificationAndStopFlush\n";
}

void testThreadSafeCliCommandQueueAndRuntimeConfig() {
  PillboxController ctrl;
  ctrl.configureSlot("A1", "comp-a1", "Initial", 10.0);

  std::thread producer([&]() {
    assert(ctrl.commandQueue().push(parseCliCommand("SET_SLOT A1 Omega-3")));
    assert(ctrl.commandQueue().push(parseCliCommand("SET_API https://custom.doseguard.local/api/v1")));
    assert(ctrl.commandQueue().push(parseCliCommand("SET_TOKEN jwt-runtime-token")));
    assert(ctrl.commandQueue().push(parseCliCommand("TARE")));
  });
  producer.join();

  assert(ctrl.commandQueue().size() == 4);
  assert(ctrl.processPendingCommands(11.25) == 4);
  assert(ctrl.findSlot("A1")->medicationName.equals("Omega-3"));
  assert(ctrl.tlsConfig().apiBaseUrl.equals("https://custom.doseguard.local/api/v1"));
  assert(ctrl.tlsConfig().bearerToken.equals("jwt-runtime-token"));
  assert(std::fabs(ctrl.stabilizer().baseline() - 11.25) < 0.001);

  std::cout << "[PASS] testThreadSafeCliCommandQueueAndRuntimeConfig\n";
}

void testTlsPemValidationAndLab3JsonContract() {
  TlsConfig cfg;
  // Truncated cert missing END marker must fail
  cfg.rootCaPem = "-----BEGIN CERTIFICATE-----\nTRUNCATED";
  assert(!cfg.isValid());

  cfg.rootCaPem = TEST_CA_PEM;
  cfg.bearerToken.assign("jwt-token-lab3");
  assert(cfg.isValid());
  assert(cfg.hasAuthToken());

  char extractedId[limits::MAX_TEXT_LEN] = {};
  const std::string serverResp = "{\"event\":{\"id\":\"evt-uuid-9876\",\"status\":\"SCHEDULED\"},\"deduplicated\":false}";
  assert(JsonContractSerializer::extractServerEventId(serverResp, extractedId, sizeof(extractedId)));
  assert(std::string(extractedId) == "evt-uuid-9876");

  TelemetryEvent telEvt;
  telEvt.timestampIso.assign("2026-12-15T08:02:00.000Z");
  telEvt.hasMassDelta = true;
  telEvt.massDeltaGrams = -0.52;
  assert(JsonContractSerializer::toTelemetryPayload(telEvt) ==
         "{\"deviceOpenedAt\":\"2026-12-15T08:02:00.000Z\",\"massDeltaGrams\":-0.52}");

  std::cout << "[PASS] testTlsPemValidationAndLab3JsonContract\n";
}

} // namespace

int main() {
  testWeightStabilizationAndTimeoutFallback();
  testLocalScheduleIdempotencyAndDaysMask();
  testPerSlotEventIdAndFallingEdgeConfirmation();
  testOfflineBufferHttpClassificationAndStopFlush();
  testThreadSafeCliCommandQueueAndRuntimeConfig();
  testTlsPemValidationAndLab3JsonContract();
  std::cout << "=== All 6 DoseGuard Lab 4 IoT test suites passed ===\n";
  return 0;
}
