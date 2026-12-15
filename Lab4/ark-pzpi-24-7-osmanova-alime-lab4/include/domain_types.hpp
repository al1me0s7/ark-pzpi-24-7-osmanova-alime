#pragma once

#include <cstdint>
#include <cstring>
#include "config.hpp"

namespace doseguard {

enum class EventKind : std::uint8_t {
  SCHEDULE_TRIGGERED = 0,
  DEVICE_OPENED = 1,
  MASS_REMOVED_UNCONFIRMED = 2,
  MANUAL_CONFIRMED = 3
};

enum class CommandKind : std::uint8_t {
  NONE = 0,
  SET_SLOT = 1,
  SET_SCHEDULE = 2,
  TARE = 3,
  STATUS = 4,
  STOP = 5,
  SET_API = 6,
  SET_TOKEN = 7
};

enum class TransportOutcome : std::uint8_t {
  OK = 0,
  RETRYABLE_ERROR = 1,
  PERMANENT_CLIENT_ERROR = 2
};

struct FixedString {
  char data[limits::MAX_TEXT_LEN];

  FixedString() { data[0] = '\0'; }

  explicit FixedString(const char* src) { assign(src); }

  void assign(const char* src) {
    if (!src) {
      data[0] = '\0';
      return;
    }
    std::strncpy(data, src, limits::MAX_TEXT_LEN - 1);
    data[limits::MAX_TEXT_LEN - 1] = '\0';
  }

  bool equals(const char* other) const {
    return other != nullptr && std::strcmp(data, other) == 0;
  }

  bool empty() const { return data[0] == '\0'; }
};

struct CompartmentSlot {
  FixedString slotCode;
  FixedString compartmentId;
  FixedString medicationName;
  FixedString activeEventId;
  FixedString lastIdempotencyKey;
  double tareMassGrams = 0.0;
  bool lidOpen = false;
  bool ledActive = false;
  bool awaitingStabilization = false;
  std::uint32_t stabilizationStartMs = 0;
};

struct LocalSchedule {
  FixedString scheduleId;
  FixedString compartmentId;
  FixedString patientId;
  FixedString slotCode;
  std::uint8_t hourUtc = 8;
  std::uint8_t minuteUtc = 0;
  // Bitmask for days of week: bit 0 = Mon .. bit 6 = Sun (0x7F = every day)
  std::uint8_t daysOfWeekMask = 0x7F;
  std::uint16_t gracePeriodMin = limits::DEFAULT_GRACE_PERIOD_MIN;
  bool active = true;
};

struct TelemetryEvent {
  EventKind kind = EventKind::SCHEDULE_TRIGGERED;
  FixedString eventId;
  FixedString scheduleId;
  FixedString compartmentId;
  FixedString patientId;
  FixedString slotCode;
  FixedString idempotencyKey;
  FixedString timestampIso;
  double massDeltaGrams = 0.0;
  bool hasMassDelta = false;
  FixedString confirmationSource;
};

struct BleCommand {
  CommandKind kind = CommandKind::NONE;
  FixedString arg1;
  FixedString arg2;
  std::uint8_t hourUtc = 0;
  std::uint8_t minuteUtc = 0;
};

} // namespace doseguard
