#include <cassert>
#include <iostream>
#include <string>

#include "pillbox_controller.hpp"

using namespace doseguard;

/**
 * Native C++17 CLI bridge compiling the real Lab 4 PillboxController and WeightStabilizer
 * so Lab 5 E2E tests send authentic IoT-generated JSON payloads to the live backend.
 */
int main(int argc, char* argv[]) {
  if (argc < 2) {
    std::cerr << "Usage: iot_contract_cli <schedule|telemetry|confirm|extract-id> [args...]\n";
    return 2;
  }

  const std::string mode = argv[1];

  if (mode == "schedule" && argc >= 7) {
    PillboxController ctrl;
    ctrl.tlsConfig().allowInsecureTestbed = true;
    ctrl.setWifiConnected(true);
    ctrl.configureSlot(argv[5], argv[3], "Vitamin D3", 10.0);

    TelemetryEvent evt;
    evt.kind = EventKind::SCHEDULE_TRIGGERED;
    evt.scheduleId.assign(argv[2]);
    evt.compartmentId.assign(argv[3]);
    evt.patientId.assign(argv[4]);
    evt.slotCode.assign(argv[5]);
    evt.timestampIso.assign(argv[6]);

    std::cout << JsonContractSerializer::toSchedulePayload(evt) << "\n";
    return 0;
  }

  if (mode == "telemetry" && argc >= 4) {
    WeightStabilizer stab;
    stab.setBaseline(50.00);
    StabilizationResult res;
    const double target = std::stod(argv[3]);
    for (int i = 0; i < 5; ++i) {
      res = stab.pushSample(target);
    }
    assert(res.stabilized);

    TelemetryEvent evt;
    evt.timestampIso.assign(argv[2]);
    evt.hasMassDelta = true;
    evt.massDeltaGrams = res.deltaFromBaselineGrams;
    std::cout << JsonContractSerializer::toTelemetryPayload(evt) << "\n";
    return 0;
  }

  if (mode == "confirm" && argc >= 3) {
    FallingEdgeButton btn;
    assert(!btn.update(true, 100));
    assert(btn.update(false, 200));

    TelemetryEvent evt;
    evt.timestampIso.assign(argv[2]);
    evt.confirmationSource.assign("BUTTON");
    std::cout << JsonContractSerializer::toConfirmPayload(evt) << "\n";
    return 0;
  }

  if (mode == "extract-id" && argc >= 3) {
    char idBuf[limits::MAX_TEXT_LEN] = {};
    if (!JsonContractSerializer::extractServerEventId(argv[2], idBuf, sizeof(idBuf))) {
      return 1;
    }
    std::cout << idBuf << "\n";
    return 0;
  }

  std::cerr << "Invalid arguments\n";
  return 2;
}
