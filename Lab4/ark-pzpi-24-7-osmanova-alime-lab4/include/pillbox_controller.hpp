#pragma once

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <string>

#ifdef ARDUINO
#include <freertos/FreeRTOS.h>
#include <freertos/portmacro.h>
#else
#include <mutex>
#endif

#include "config.hpp"
#include "domain_types.hpp"
#include "tls_transport.hpp"
#include "weight_stabilizer.hpp"

namespace doseguard {

/**
 * Thread-safe fixed-capacity command queue for BLE / Serial CLI input.
 * Uses zero dynamic allocation (no new/delete) to avoid heap fragmentation.
 */
class CommandQueue {
public:
  bool push(const BleCommand& cmd) {
    lock();
    bool ok = false;
    if (count_ < limits::MAX_BLE_COMMANDS) {
      items_[tail_] = cmd;
      tail_ = (tail_ + 1) % limits::MAX_BLE_COMMANDS;
      ++count_;
      ok = true;
    }
    unlock();
    return ok;
  }

  bool pop(BleCommand& out) {
    lock();
    bool ok = false;
    if (count_ > 0) {
      out = items_[head_];
      head_ = (head_ + 1) % limits::MAX_BLE_COMMANDS;
      --count_;
      ok = true;
    }
    unlock();
    return ok;
  }

  std::size_t size() {
    lock();
    const std::size_t n = count_;
    unlock();
    return n;
  }

private:
  void lock() {
#ifdef ARDUINO
    portENTER_CRITICAL(&mux_);
#else
    mutex_.lock();
#endif
  }

  void unlock() {
#ifdef ARDUINO
    portEXIT_CRITICAL(&mux_);
#else
    mutex_.unlock();
#endif
  }

  BleCommand items_[limits::MAX_BLE_COMMANDS] = {};
  std::size_t head_ = 0;
  std::size_t tail_ = 0;
  std::size_t count_ = 0;
#ifdef ARDUINO
  portMUX_TYPE mux_ = portMUX_INITIALIZER_UNLOCKED;
#else
  std::mutex mutex_;
#endif
};

/**
 * Fixed-capacity FIFO buffer (64 events; oldest overwritten on overflow)
 * for offline telemetry persistence during Wi-Fi outages.
 * Distinguishes retryable errors (stop & keep) from permanent 4xx errors (drop).
 */
class OfflineEventQueue {
public:
  bool enqueue(const TelemetryEvent& evt) {
    if (count_ >= limits::MAX_OFFLINE_EVENTS) {
      head_ = (head_ + 1) % limits::MAX_OFFLINE_EVENTS;
      --count_;
    }
    items_[tail_] = evt;
    tail_ = (tail_ + 1) % limits::MAX_OFFLINE_EVENTS;
    ++count_;
    return true;
  }

  std::size_t pendingCount() const { return count_; }

  std::size_t flush(const std::function<TransportOutcome(const TelemetryEvent&)>& sender) {
    std::size_t delivered = 0;
    while (count_ > 0) {
      const TransportOutcome outcome = sender(items_[head_]);
      if (outcome == TransportOutcome::RETRYABLE_ERROR) {
        break;
      }
      head_ = (head_ + 1) % limits::MAX_OFFLINE_EVENTS;
      --count_;
      if (outcome == TransportOutcome::OK) {
        ++delivered;
      }
    }
    return delivered;
  }

private:
  TelemetryEvent items_[limits::MAX_OFFLINE_EVENTS] = {};
  std::size_t head_ = 0;
  std::size_t tail_ = 0;
  std::size_t count_ = 0;
};

/**
 * Falling-edge (HIGH -> LOW) button detector with software debounce.
 */
class FallingEdgeButton {
public:
  bool update(bool currentLevelHigh, std::uint32_t nowMs) {
    bool fallingEdgeTriggered = false;
    if (lastLevelHigh_ && !currentLevelHigh) {
      if (!hasTriggered_ || (nowMs - lastTriggerMs_) >= limits::BUTTON_DEBOUNCE_MS) {
        fallingEdgeTriggered = true;
        lastTriggerMs_ = nowMs;
        hasTriggered_ = true;
      }
    }
    lastLevelHigh_ = currentLevelHigh;
    return fallingEdgeTriggered;
  }

private:
  bool lastLevelHigh_ = true;
  bool hasTriggered_ = false;
  std::uint32_t lastTriggerMs_ = 0;
};

/**
 * Serializes IoT events into JSON payloads strictly compatible with DoseGuard Lab 3 REST API.
 * Provides fixed-buffer snprintf methods for zero-heap ESP32 transport and std::string wrappers.
 */
class JsonContractSerializer {
public:
  static void writeSchedulePayload(const TelemetryEvent& evt, char* buf, std::size_t bufSize) {
    std::snprintf(
        buf,
        bufSize,
        "{\"scheduleId\":\"%s\",\"compartmentId\":\"%s\",\"patientId\":\"%s\",\"slotCode\":\"%s\",\"scheduledForUtc\":\"%s\"}",
        evt.scheduleId.data,
        evt.compartmentId.data,
        evt.patientId.data,
        evt.slotCode.data,
        evt.timestampIso.data);
  }

  static void writeTelemetryPayload(const TelemetryEvent& evt, char* buf, std::size_t bufSize) {
    if (evt.hasMassDelta) {
      std::snprintf(
          buf,
          bufSize,
          "{\"deviceOpenedAt\":\"%s\",\"massDeltaGrams\":%.2f}",
          evt.timestampIso.data,
          evt.massDeltaGrams);
    } else {
      std::snprintf(
          buf,
          bufSize,
          "{\"deviceOpenedAt\":\"%s\"}",
          evt.timestampIso.data);
    }
  }

  static void writeConfirmPayload(const TelemetryEvent& evt, char* buf, std::size_t bufSize) {
    std::snprintf(
        buf,
        bufSize,
        "{\"confirmedAt\":\"%s\",\"source\":\"%s\"}",
        evt.timestampIso.data,
        evt.confirmationSource.empty() ? "BUTTON" : evt.confirmationSource.data);
  }

  static std::string toSchedulePayload(const TelemetryEvent& evt) {
    char buf[512];
    writeSchedulePayload(evt, buf, sizeof(buf));
    return std::string(buf);
  }

  static std::string toTelemetryPayload(const TelemetryEvent& evt) {
    char buf[384];
    writeTelemetryPayload(evt, buf, sizeof(buf));
    return std::string(buf);
  }

  static std::string toConfirmPayload(const TelemetryEvent& evt) {
    char buf[256];
    writeConfirmPayload(evt, buf, sizeof(buf));
    return std::string(buf);
  }

  static bool extractServerEventId(const char* responseJson, char* out, std::size_t outSize) {
    if (!responseJson || !out || outSize < 2) {
      return false;
    }
    const char* idKey = std::strstr(responseJson, "\"id\":\"");
    if (!idKey) {
      return false;
    }
    const char* valStart = idKey + 6;
    const char* valEnd = std::strchr(valStart, '"');
    if (!valEnd || valEnd <= valStart) {
      return false;
    }
    const std::size_t len = static_cast<std::size_t>(valEnd - valStart);
    if (len >= outSize) {
      return false;
    }
    std::memcpy(out, valStart, len);
    out[len] = '\0';
    return true;
  }

  static bool extractServerEventId(const std::string& responseJson, char* out, std::size_t outSize) {
    return extractServerEventId(responseJson.c_str(), out, outSize);
  }
};

/**
 * Parses text BLE / Serial CLI commands into fixed-size BleCommand structures.
 */
inline BleCommand parseCliCommand(const char* line) {
  BleCommand cmd;
  if (!line || line[0] == '\0') {
    return cmd;
  }

  if (std::strncmp(line, "STOP", 4) == 0) {
    cmd.kind = CommandKind::STOP;
  } else if (std::strncmp(line, "TARE", 4) == 0) {
    cmd.kind = CommandKind::TARE;
  } else if (std::strncmp(line, "STATUS", 6) == 0) {
    cmd.kind = CommandKind::STATUS;
  } else if (std::strncmp(line, "SET_API ", 8) == 0) {
    char urlBuf[92] = {};
    if (std::sscanf(line + 8, "%91s", urlBuf) == 1) {
      cmd.kind = CommandKind::SET_API;
      cmd.arg1.assign(urlBuf);
    }
  } else if (std::strncmp(line, "SET_TOKEN ", 10) == 0) {
    char tokBuf[92] = {};
    if (std::sscanf(line + 10, "%91s", tokBuf) == 1) {
      cmd.kind = CommandKind::SET_TOKEN;
      cmd.arg1.assign(tokBuf);
    }
  } else if (std::strncmp(line, "SET_SLOT ", 9) == 0) {
    char slotBuf[32] = {};
    char medBuf[64] = {};
    if (std::sscanf(line + 9, "%31s %63[^\n]", slotBuf, medBuf) >= 2) {
      cmd.kind = CommandKind::SET_SLOT;
      cmd.arg1.assign(slotBuf);
      cmd.arg2.assign(medBuf);
    }
  } else if (std::strncmp(line, "SET_SCHEDULE ", 13) == 0) {
    char slotBuf[32] = {};
    unsigned hh = 0;
    unsigned mm = 0;
    if (std::sscanf(line + 13, "%31s %u:%u", slotBuf, &hh, &mm) == 3 && hh < 24 && mm < 60) {
      cmd.kind = CommandKind::SET_SCHEDULE;
      cmd.arg1.assign(slotBuf);
      cmd.hourUtc = static_cast<std::uint8_t>(hh);
      cmd.minuteUtc = static_cast<std::uint8_t>(mm);
    }
  }
  return cmd;
}

/**
 * Core event-driven FSM for the DoseGuard ESP32 smart pillbox.
 * Maintains per-slot activeEventId and stabilization state.
 */
class PillboxController {
public:
  using TransportFn = std::function<TransportOutcome(const TelemetryEvent&)>;

  void setTransport(TransportFn fn) { transport_ = std::move(fn); }
  void setWifiConnected(bool connected) { wifiConnected_ = connected; }
  bool isWifiConnected() const { return wifiConnected_; }
  bool isSessionStopped() const { return sessionStopped_; }
  void resumeSession() { sessionStopped_ = false; }

  TlsConfig& tlsConfig() { return tlsConfig_; }
  const TlsConfig& tlsConfig() const { return tlsConfig_; }
  CommandQueue& commandQueue() { return cmdQueue_; }
  WeightStabilizer& stabilizer() { return stabilizer_; }
  std::size_t pendingOfflineCount() const { return offlineQueue_.pendingCount(); }

  WeightStabilizer* slotStabilizer(const char* slotCode) {
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        return &slotStabilizers_[i];
      }
    }
    return nullptr;
  }

  void setSlotActiveEventId(const char* slotCode, const char* serverEventId) {
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        slots_[i].activeEventId.assign(serverEventId);
        return;
      }
    }
  }

  const char* slotActiveEventId(const char* slotCode) const {
    const CompartmentSlot* s = findSlot(slotCode);
    return s ? s->activeEventId.data : "";
  }

  bool configureSlot(const char* slotCode, const char* compartmentId, const char* medName, double tareGrams) {
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        slots_[i].compartmentId.assign(compartmentId);
        slots_[i].medicationName.assign(medName);
        slots_[i].tareMassGrams = tareGrams;
        return true;
      }
    }
    if (slotCount_ >= limits::MAX_SLOTS) {
      return false;
    }
    CompartmentSlot& s = slots_[slotCount_++];
    s.slotCode.assign(slotCode);
    s.compartmentId.assign(compartmentId);
    s.medicationName.assign(medName);
    s.tareMassGrams = tareGrams;
    return true;
  }

  CompartmentSlot* findSlotMut(const char* slotCode) {
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        return &slots_[i];
      }
    }
    return nullptr;
  }

  const CompartmentSlot* findSlot(const char* slotCode) const {
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        return &slots_[i];
      }
    }
    return nullptr;
  }

  bool addSchedule(const LocalSchedule& sched) {
    if (scheduleCount_ >= limits::MAX_SCHEDULES) {
      return false;
    }
    schedules_[scheduleCount_++] = sched;
    return true;
  }

  /**
   * Evaluates local RTC UTC time against stored schedules (respecting daysOfWeekMask).
   * Deduplicates reminders via idempotency key unified with Lab 3 server:
   * scheduleId:slotCode:YYYY-MM-DDTHH:MM.
   * dayOfWeek: 1 = Monday .. 7 = Sunday.
   */
  std::size_t evaluateLocalSchedule(
      std::uint16_t year,
      std::uint8_t month,
      std::uint8_t day,
      std::uint8_t hourUtc,
      std::uint8_t minuteUtc,
      std::uint8_t dayOfWeek = 1) {
    std::size_t triggered = 0;
    const std::uint8_t dayBit =
        (dayOfWeek >= 1 && dayOfWeek <= 7) ? static_cast<std::uint8_t>(1u << (dayOfWeek - 1)) : 0x7F;

    char minuteSlotBuf[24];
    char isoBuf[32];
    std::snprintf(
        minuteSlotBuf,
        sizeof(minuteSlotBuf),
        "%04u-%02u-%02uT%02u:%02u",
        year,
        month,
        day,
        hourUtc,
        minuteUtc);
    std::snprintf(
        isoBuf,
        sizeof(isoBuf),
        "%04u-%02u-%02uT%02u:%02u:00.000Z",
        year,
        month,
        day,
        hourUtc,
        minuteUtc);

    for (std::size_t i = 0; i < scheduleCount_; ++i) {
      const LocalSchedule& sc = schedules_[i];
      if (!sc.active || sc.hourUtc != hourUtc || sc.minuteUtc != minuteUtc) {
        continue;
      }
      if ((sc.daysOfWeekMask & dayBit) == 0) {
        continue;
      }
      char keyBuf[256];
      std::snprintf(keyBuf, sizeof(keyBuf), "%s:%s:%s", sc.scheduleId.data, sc.slotCode.data, minuteSlotBuf);
      if (wasKeyFired(keyBuf)) {
        continue;
      }
      markKeyFired(keyBuf);

      CompartmentSlot* slot = findSlotMut(sc.slotCode.data);
      if (slot) {
        slot->ledActive = true;
        slot->lastIdempotencyKey.assign(keyBuf);
      }

      TelemetryEvent evt;
      evt.kind = EventKind::SCHEDULE_TRIGGERED;
      evt.scheduleId = sc.scheduleId;
      evt.compartmentId = sc.compartmentId;
      evt.patientId = sc.patientId;
      evt.slotCode = sc.slotCode;
      evt.idempotencyKey.assign(keyBuf);
      evt.timestampIso.assign(isoBuf);

      emitEvent(evt);
      ++triggered;
    }
    return triggered;
  }

  void onCompartmentOpened(const char* slotCode, double currentPlatformGrams) {
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        slots_[i].lidOpen = true;
        slots_[i].ledActive = false; // Extinguish reminder LED once user opens target compartment
        slots_[i].awaitingStabilization = false;
        lastActiveSlotCode_ = slots_[i].slotCode;
        slotStabilizers_[i].setBaseline(currentPlatformGrams);
        stabilizer_.setBaseline(currentPlatformGrams);
        return;
      }
    }
  }

  void beginStabilization(const char* slotCode, std::uint32_t nowMs) {
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        slots_[i].lidOpen = false;
        slots_[i].awaitingStabilization = true;
        slots_[i].stabilizationStartMs = nowMs;
        slotStabilizers_[i].resetWindow();
        stabilizer_.resetWindow();
        return;
      }
    }
  }

  /**
   * Emits DEVICE_OPENED without mass delta if HX711 fails to stabilize within STABILIZATION_TIMEOUT_MS.
   */
  bool checkStabilizationTimeout(const char* slotCode, std::uint32_t nowMs, const char* timestampIso) {
    CompartmentSlot* slot = findSlotMut(slotCode);
    if (!slot || !slot->awaitingStabilization) {
      return false;
    }
    if ((nowMs - slot->stabilizationStartMs) < limits::STABILIZATION_TIMEOUT_MS) {
      return false;
    }
    slot->awaitingStabilization = false;

    TelemetryEvent evt;
    evt.kind = EventKind::DEVICE_OPENED;
    evt.eventId = slot->activeEventId;
    evt.idempotencyKey = slot->lastIdempotencyKey;
    evt.compartmentId = slot->compartmentId;
    evt.slotCode = slot->slotCode;
    evt.timestampIso.assign(timestampIso);
    evt.hasMassDelta = false;
    emitEvent(evt);
    return true;
  }

  /**
   * Called after lid closure when HX711 reading stabilizes.
   * Never sets MANUAL_CONFIRMED; records DEVICE_OPENED or MASS_REMOVED_UNCONFIRMED.
   */
  bool onCompartmentClosedWithStabilizedMass(
      const char* slotCode,
      const StabilizationResult& stab,
      const char* timestampIso) {
    if (!stab.stabilized) {
      return false;
    }
    CompartmentSlot* slot = findSlotMut(slotCode);
    if (!slot) {
      return false;
    }
    slot->lidOpen = false;
    slot->awaitingStabilization = false;

    TelemetryEvent evt;
    evt.kind = stab.significantRemovalDetected
                   ? EventKind::MASS_REMOVED_UNCONFIRMED
                   : EventKind::DEVICE_OPENED;
    evt.eventId = slot->activeEventId;
    evt.idempotencyKey = slot->lastIdempotencyKey;
    evt.compartmentId = slot->compartmentId;
    evt.slotCode = slot->slotCode;
    evt.timestampIso.assign(timestampIso);
    evt.hasMassDelta = true;
    evt.massDeltaGrams = stab.deltaFromBaselineGrams;

    emitEvent(evt);
    return true;
  }

  /**
   * Processes physical confirmation button strictly on falling edge (HIGH -> LOW).
   */
  bool onConfirmButtonSample(bool pinHigh, std::uint32_t nowMs, const char* timestampIso) {
    if (!confirmButton_.update(pinHigh, nowMs)) {
      return false;
    }

    for (std::size_t i = 0; i < slotCount_; ++i) {
      slots_[i].ledActive = false;
    }

    const CompartmentSlot* targetSlot = findSlot(lastActiveSlotCode_.data);
    TelemetryEvent evt;
    evt.kind = EventKind::MANUAL_CONFIRMED;
    evt.slotCode = lastActiveSlotCode_;
    if (targetSlot) {
      evt.eventId = targetSlot->activeEventId;
      evt.idempotencyKey = targetSlot->lastIdempotencyKey;
      evt.compartmentId = targetSlot->compartmentId;
    }
    evt.timestampIso.assign(timestampIso);
    evt.confirmationSource.assign("BUTTON");

    emitEvent(evt);
    return true;
  }

  /**
   * Drains queued BLE / Serial CLI commands safely in main loop context.
   * Forces an immediate offline buffer flush on STOP command.
   */
  std::size_t processPendingCommands(double currentPlatformGrams) {
    BleCommand cmd;
    std::size_t processed = 0;
    while (cmdQueue_.pop(cmd)) {
      ++processed;
      switch (cmd.kind) {
        case CommandKind::SET_SLOT:
          configureSlot(cmd.arg1.data, cmd.arg1.data, cmd.arg2.data, currentPlatformGrams);
          break;
        case CommandKind::SET_SCHEDULE:
          for (std::size_t i = 0; i < scheduleCount_; ++i) {
            if (schedules_[i].slotCode.equals(cmd.arg1.data)) {
              schedules_[i].hourUtc = cmd.hourUtc;
              schedules_[i].minuteUtc = cmd.minuteUtc;
            }
          }
          break;
        case CommandKind::SET_API:
          tlsConfig_.apiBaseUrl = cmd.arg1;
          break;
        case CommandKind::SET_TOKEN:
          tlsConfig_.bearerToken = cmd.arg1;
          break;
        case CommandKind::TARE:
          stabilizer_.setBaseline(currentPlatformGrams);
          break;
        case CommandKind::STOP:
          forceFlushOfflineBuffer();
          sessionStopped_ = true;
          break;
        case CommandKind::STATUS:
        case CommandKind::NONE:
          break;
      }
    }
    return processed;
  }

  std::size_t forceFlushOfflineBuffer() {
    if (!wifiConnected_ || !transport_ || !tlsConfig_.isValid()) {
      return 0;
    }
    return offlineQueue_.flush([this](const TelemetryEvent& queued) {
      TelemetryEvent copy = queued;
      // If event was buffered offline before receiving server UUID, attach latest resolved slot eventId
      if (copy.eventId.empty() && !copy.slotCode.empty()) {
        const CompartmentSlot* s = findSlot(copy.slotCode.data);
        if (s && !s->activeEventId.empty()) {
          copy.eventId = s->activeEventId;
        }
      }
      return transport_(copy);
    });
  }

  /**
   * Background Wi-Fi reconnect hook and periodic idle resend of buffered events.
   */
  std::size_t tickMaintenance(
      std::uint32_t nowMs,
      const std::function<bool()>& tryReconnectWifi) {
    if (!wifiConnected_) {
      if ((nowMs - lastReconnectAttemptMs_) >= limits::WIFI_RECONNECT_INTERVAL_MS) {
        lastReconnectAttemptMs_ = nowMs;
        if (tryReconnectWifi && tryReconnectWifi()) {
          wifiConnected_ = true;
        }
      }
      return 0;
    }

    if (offlineQueue_.pendingCount() > 0 &&
        (nowMs - lastIdleResendMs_) >= limits::IDLE_RESEND_INTERVAL_MS) {
      lastIdleResendMs_ = nowMs;
      return forceFlushOfflineBuffer();
    }
    return 0;
  }

private:
  void emitEvent(const TelemetryEvent& evt) {
    if (wifiConnected_ && transport_ && tlsConfig_.isValid()) {
      if (offlineQueue_.pendingCount() > 0) {
        forceFlushOfflineBuffer();
      }
      const TransportOutcome outcome = transport_(evt);
      if (outcome == TransportOutcome::RETRYABLE_ERROR) {
        offlineQueue_.enqueue(evt);
      }
      // Permanent 4xx errors are intentionally not re-queued to avoid infinite retry loops
    } else {
      offlineQueue_.enqueue(evt);
    }
  }

  bool wasKeyFired(const char* key) const {
    for (std::size_t i = 0; i < firedKeyCount_; ++i) {
      if (firedKeys_[i].equals(key)) {
        return true;
      }
    }
    return false;
  }

  void markKeyFired(const char* key) {
    if (firedKeyCount_ < limits::MAX_FIRED_KEYS) {
      firedKeys_[firedKeyCount_++].assign(key);
    } else {
      for (std::size_t i = 1; i < limits::MAX_FIRED_KEYS; ++i) {
        firedKeys_[i - 1] = firedKeys_[i];
      }
      firedKeys_[limits::MAX_FIRED_KEYS - 1].assign(key);
    }
  }

  CompartmentSlot slots_[limits::MAX_SLOTS] = {};
  WeightStabilizer slotStabilizers_[limits::MAX_SLOTS] = {};
  std::size_t slotCount_ = 0;

  LocalSchedule schedules_[limits::MAX_SCHEDULES] = {};
  std::size_t scheduleCount_ = 0;

  FixedString firedKeys_[limits::MAX_FIRED_KEYS] = {};
  std::size_t firedKeyCount_ = 0;

  FixedString lastActiveSlotCode_;

  WeightStabilizer stabilizer_;
  FallingEdgeButton confirmButton_;
  OfflineEventQueue offlineQueue_;
  CommandQueue cmdQueue_;
  TlsConfig tlsConfig_;
  TransportFn transport_;

  bool wifiConnected_ = false;
  bool sessionStopped_ = false;
  std::uint32_t lastReconnectAttemptMs_ = 0;
  std::uint32_t lastIdleResendMs_ = 0;
};

} // namespace doseguard
