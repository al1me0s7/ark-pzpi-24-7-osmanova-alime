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
 * Thread-safe fixed-capacity command queue for BLE callbacks and Serial CLI.
 * Uses zero dynamic allocation (no new/delete) to avoid heap fragmentation and leaks.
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
 * Fixed-capacity FIFO buffer for offline telemetry persistence during Wi-Fi outages.
 */
class OfflineEventQueue {
public:
  bool enqueue(const TelemetryEvent& evt) {
    if (count_ >= limits::MAX_OFFLINE_EVENTS) {
      // Overwrite oldest item to keep the buffer bounded
      head_ = (head_ + 1) % limits::MAX_OFFLINE_EVENTS;
      --count_;
    }
    items_[tail_] = evt;
    tail_ = (tail_ + 1) % limits::MAX_OFFLINE_EVENTS;
    ++count_;
    return true;
  }

  std::size_t pendingCount() const { return count_; }

  std::size_t flush(const std::function<bool(const TelemetryEvent&)>& sender) {
    std::size_t delivered = 0;
    while (count_ > 0) {
      if (!sender(items_[head_])) {
        break;
      }
      head_ = (head_ + 1) % limits::MAX_OFFLINE_EVENTS;
      --count_;
      ++delivered;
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
 */
class JsonContractSerializer {
public:
  static std::string toSchedulePayload(const TelemetryEvent& evt) {
    char buf[512];
    std::snprintf(
        buf,
        sizeof(buf),
        "{\"scheduleId\":\"%s\",\"compartmentId\":\"%s\",\"patientId\":\"%s\",\"slotCode\":\"%s\",\"scheduledForUtc\":\"%s\"}",
        evt.scheduleId.data,
        evt.compartmentId.data,
        evt.patientId.data,
        evt.slotCode.data,
        evt.timestampIso.data);
    return std::string(buf);
  }

  static std::string toTelemetryPayload(const TelemetryEvent& evt) {
    char buf[384];
    if (evt.hasMassDelta) {
      std::snprintf(
          buf,
          sizeof(buf),
          "{\"deviceOpenedAt\":\"%s\",\"massDeltaGrams\":%.2f}",
          evt.timestampIso.data,
          evt.massDeltaGrams);
    } else {
      std::snprintf(
          buf,
          sizeof(buf),
          "{\"deviceOpenedAt\":\"%s\"}",
          evt.timestampIso.data);
    }
    return std::string(buf);
  }

  static std::string toConfirmPayload(const TelemetryEvent& evt) {
    char buf[256];
    std::snprintf(
        buf,
        sizeof(buf),
        "{\"confirmedAt\":\"%s\",\"source\":\"%s\"}",
        evt.timestampIso.data,
        evt.confirmationSource.empty() ? "BUTTON" : evt.confirmationSource.data);
    return std::string(buf);
  }

  /**
   * Extracts server-generated event UUID from POST /intake-events/schedule response
   * of shape {"event":{"id":"<uuid>",...},"deduplicated":false}.
   */
  static bool extractServerEventId(const std::string& responseJson, char* out, std::size_t outSize) {
    if (!out || outSize < 2) {
      return false;
    }
    const std::size_t idKeyPos = responseJson.find("\"id\":\"");
    if (idKeyPos == std::string::npos) {
      return false;
    }
    const std::size_t valStart = idKeyPos + 6;
    const std::size_t valEnd = responseJson.find('"', valStart);
    if (valEnd == std::string::npos || valEnd <= valStart) {
      return false;
    }
    const std::size_t len = valEnd - valStart;
    if (len >= outSize) {
      return false;
    }
    std::memcpy(out, responseJson.data() + valStart, len);
    out[len] = '\0';
    return true;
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
 */
class PillboxController {
public:
  using TransportFn = std::function<bool(const TelemetryEvent&)>;

  void setTransport(TransportFn fn) { transport_ = std::move(fn); }
  void setWifiConnected(bool connected) { wifiConnected_ = connected; }
  bool isWifiConnected() const { return wifiConnected_; }
  bool isSessionStopped() const { return sessionStopped_; }
  void resumeSession() { sessionStopped_ = false; }
  void setActiveEventId(const char* serverEventId) { activeEventId_.assign(serverEventId); }
  const char* activeEventId() const { return activeEventId_.data; }

  TlsConfig& tlsConfig() { return tlsConfig_; }
  const TlsConfig& tlsConfig() const { return tlsConfig_; }
  CommandQueue& commandQueue() { return cmdQueue_; }
  WeightStabilizer& stabilizer() { return stabilizer_; }
  std::size_t pendingOfflineCount() const { return offlineQueue_.pendingCount(); }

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
   * Evaluates local DS3231 UTC time against stored schedules.
   * Deduplicates reminders via idempotency key unified with Lab 3 server:
   * scheduleId:slotCode:YYYY-MM-DDTHH:MM.
   */
  std::size_t evaluateLocalSchedule(
      std::uint16_t year,
      std::uint8_t month,
      std::uint8_t day,
      std::uint8_t hourUtc,
      std::uint8_t minuteUtc) {
    std::size_t triggered = 0;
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
      char keyBuf[160];
      std::snprintf(keyBuf, sizeof(keyBuf), "%s:%s:%s", sc.scheduleId.data, sc.slotCode.data, minuteSlotBuf);
      if (wasKeyFired(keyBuf)) {
        continue;
      }
      markKeyFired(keyBuf);

      // Illuminate target compartment LED
      for (std::size_t s = 0; s < slotCount_; ++s) {
        if (slots_[s].slotCode.equals(sc.slotCode.data)) {
          slots_[s].ledActive = true;
        }
      }

      TelemetryEvent evt;
      evt.kind = EventKind::SCHEDULE_TRIGGERED;
      evt.scheduleId = sc.scheduleId;
      evt.compartmentId = sc.compartmentId;
      evt.patientId = sc.patientId;
      evt.slotCode = sc.slotCode;
      evt.idempotencyKey.assign(keyBuf);
      evt.timestampIso.assign(isoBuf);
      activeEventId_ = evt.idempotencyKey;

      emitEvent(evt);
      ++triggered;
    }
    return triggered;
  }

  void onCompartmentOpened(const char* slotCode, double currentPlatformGrams) {
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        slots_[i].lidOpen = true;
        activeSlotCode_ = slots_[i].slotCode;
        stabilizer_.setBaseline(currentPlatformGrams);
        return;
      }
    }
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
    for (std::size_t i = 0; i < slotCount_; ++i) {
      if (slots_[i].slotCode.equals(slotCode)) {
        slots_[i].lidOpen = false;

        TelemetryEvent evt;
        evt.kind = stab.significantRemovalDetected
                       ? EventKind::MASS_REMOVED_UNCONFIRMED
                       : EventKind::DEVICE_OPENED;
        evt.eventId = activeEventId_;
        evt.compartmentId = slots_[i].compartmentId;
        evt.slotCode = slots_[i].slotCode;
        evt.timestampIso.assign(timestampIso);
        evt.hasMassDelta = true;
        evt.massDeltaGrams = stab.deltaFromBaselineGrams;

        emitEvent(evt);
        return true;
      }
    }
    return false;
  }

  /**
   * Processes physical confirmation button strictly on falling edge (HIGH -> LOW).
   */
  bool onConfirmButtonSample(bool pinHigh, std::uint32_t nowMs, const char* timestampIso) {
    if (!confirmButton_.update(pinHigh, nowMs)) {
      return false;
    }

    // Turn off active reminder LEDs upon explicit manual confirmation
    for (std::size_t i = 0; i < slotCount_; ++i) {
      slots_[i].ledActive = false;
    }

    TelemetryEvent evt;
    evt.kind = EventKind::MANUAL_CONFIRMED;
    evt.eventId = activeEventId_;
    evt.slotCode = activeSlotCode_;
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
    return offlineQueue_.flush(transport_);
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
        offlineQueue_.flush(transport_);
      }
      if (!transport_(evt)) {
        offlineQueue_.enqueue(evt);
      }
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
      // Shift oldest key out to keep bounded memory
      for (std::size_t i = 1; i < limits::MAX_FIRED_KEYS; ++i) {
        firedKeys_[i - 1] = firedKeys_[i];
      }
      firedKeys_[limits::MAX_FIRED_KEYS - 1].assign(key);
    }
  }

  CompartmentSlot slots_[limits::MAX_SLOTS] = {};
  std::size_t slotCount_ = 0;

  LocalSchedule schedules_[limits::MAX_SCHEDULES] = {};
  std::size_t scheduleCount_ = 0;

  FixedString firedKeys_[limits::MAX_FIRED_KEYS] = {};
  std::size_t firedKeyCount_ = 0;

  FixedString activeEventId_;
  FixedString activeSlotCode_;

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
