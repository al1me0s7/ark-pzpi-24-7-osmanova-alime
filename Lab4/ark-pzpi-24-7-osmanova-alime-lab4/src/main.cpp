#include <Arduino.h>
#include <HTTPClient.h>
#include <RTClib.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include <ctime>
#include "HX711.h"

#include "config.hpp"
#include "pillbox_controller.hpp"

namespace {

constexpr const char* WIFI_SSID = "Wokwi-GUEST";
constexpr const char* WIFI_PASSWORD = "";
constexpr float HX711_CALIBRATION_FACTOR = 420.0f;

// Default RFC 4122 UUIDs (overridable via Serial CLI commands SET_API / SET_TOKEN / SET_SLOT)
constexpr const char* DEFAULT_PATIENT_UUID = "11111111-1111-4111-8111-111111111111";
constexpr const char* DEFAULT_COMP_A1_UUID = "22222222-2222-4222-8222-222222222221";
constexpr const char* DEFAULT_COMP_A2_UUID = "22222222-2222-4222-8222-222222222222";
constexpr const char* DEFAULT_SCHED_A1_UUID = "33333333-3333-4333-8333-333333333331";

// Root CA PEM placeholder (replace with deployment CA PEM; Wokwi testbed uses explicit flag)
constexpr const char* DOSEGUARD_ROOT_CA_PEM =
    "-----BEGIN CERTIFICATE-----\n"
    "MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAw\n"
    "-----END CERTIFICATE-----\n";

// Note: Wokwi provides DS1307 I2C (0x68) which is register-compatible with DS3231 target hardware
RTC_DS1307 rtc;
HX711 scale;
doseguard::PillboxController controller;

bool prevReedA1Open = false;
bool prevReedA2Open = false;
bool ntpSynced = false;
double lastValidGrams = 0.0;
char serialBuf[128] = {};
std::size_t serialIdx = 0;

void formatUtcIso(const DateTime& dt, char* out, std::size_t outSize) {
  std::snprintf(
      out,
      outSize,
      "%04u-%02u-%02uT%02u:%02u:%02u.000Z",
      dt.year(),
      dt.month(),
      dt.day(),
      dt.hour(),
      dt.minute(),
      dt.second());
}

std::uint8_t toIsoDayOfWeek(const DateTime& dt) {
  const std::uint8_t dow = dt.dayOfTheWeek(); // 0=Sun..6=Sat
  return (dow == 0) ? 7 : dow;
}

doseguard::TransportOutcome sendEventOverHttps(const doseguard::TelemetryEvent& evt) {
  if (WiFi.status() != WL_CONNECTED || !controller.tlsConfig().isValid()) {
    return doseguard::TransportOutcome::RETRYABLE_ERROR;
  }

  WiFiClientSecure secureClient;
  if (controller.tlsConfig().allowInsecureTestbed) {
    secureClient.setInsecure();
  } else {
    secureClient.setCACert(controller.tlsConfig().rootCaPem);
  }

  char urlBuf[256];
  char payloadBuf[512];
  char authBuf[160];
  bool usePatch = false;

  if (evt.kind == doseguard::EventKind::SCHEDULE_TRIGGERED) {
    std::snprintf(urlBuf, sizeof(urlBuf), "%s/intake-events/schedule", controller.tlsConfig().apiBaseUrl.data);
    doseguard::JsonContractSerializer::writeSchedulePayload(evt, payloadBuf, sizeof(payloadBuf));
  } else {
    const char* resolvedId = !evt.eventId.empty()
                                 ? evt.eventId.data
                                 : controller.slotActiveEventId(evt.slotCode.data);
    if (!resolvedId || resolvedId[0] == '\0') {
      return doseguard::TransportOutcome::RETRYABLE_ERROR;
    }
    if (evt.kind == doseguard::EventKind::MANUAL_CONFIRMED) {
      std::snprintf(urlBuf, sizeof(urlBuf), "%s/intake-events/%s/confirm", controller.tlsConfig().apiBaseUrl.data, resolvedId);
      doseguard::JsonContractSerializer::writeConfirmPayload(evt, payloadBuf, sizeof(payloadBuf));
    } else {
      std::snprintf(urlBuf, sizeof(urlBuf), "%s/intake-events/%s/telemetry", controller.tlsConfig().apiBaseUrl.data, resolvedId);
      doseguard::JsonContractSerializer::writeTelemetryPayload(evt, payloadBuf, sizeof(payloadBuf));
    }
    usePatch = true;
  }

  HTTPClient http;
  http.setTimeout(doseguard::net::HTTP_TIMEOUT_MS);
  if (!http.begin(secureClient, urlBuf)) {
    return doseguard::TransportOutcome::RETRYABLE_ERROR;
  }
  http.addHeader("Content-Type", "application/json");
  if (controller.tlsConfig().hasAuthToken()) {
    std::snprintf(authBuf, sizeof(authBuf), "Bearer %s", controller.tlsConfig().bearerToken.data);
    http.addHeader("Authorization", authBuf);
  }

  const int code = usePatch ? http.PATCH(payloadBuf) : http.POST(payloadBuf);
  if (code >= 200 && code < 300 && evt.kind == doseguard::EventKind::SCHEDULE_TRIGGERED) {
    const String respBody = http.getString();
    char serverEventId[doseguard::limits::MAX_TEXT_LEN] = {};
    if (doseguard::JsonContractSerializer::extractServerEventId(
            respBody.c_str(), serverEventId, sizeof(serverEventId))) {
      controller.setSlotActiveEventId(evt.slotCode.data, serverEventId);
    }
  }
  http.end();
  return doseguard::classifyHttpStatus(code);
}

void syncHardwareIndicators() {
  const auto* slotA1 = controller.findSlot("A1");
  const auto* slotA2 = controller.findSlot("A2");
  const bool a1On = slotA1 != nullptr && slotA1->ledActive;
  const bool a2On = slotA2 != nullptr && slotA2->ledActive;

  digitalWrite(doseguard::pins::LED_SLOT_A1, a1On ? HIGH : LOW);
  digitalWrite(doseguard::pins::LED_SLOT_A2, a2On ? HIGH : LOW);
  if (a1On || a2On) {
    tone(doseguard::pins::BUZZER, 2000, doseguard::limits::BUZZER_PULSE_MS);
  }
}

void pollSerialCliBridge() {
  while (Serial.available() > 0) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\n' || c == '\r') {
      if (serialIdx > 0) {
        serialBuf[serialIdx] = '\0';
        const doseguard::BleCommand cmd = doseguard::parseCliCommand(serialBuf);
        if (cmd.kind != doseguard::CommandKind::NONE) {
          controller.commandQueue().push(cmd);
        }
        serialIdx = 0;
      }
    } else if (serialIdx + 1 < sizeof(serialBuf)) {
      serialBuf[serialIdx++] = c;
    }
  }
}

} // namespace

void setup() {
  Serial.begin(115200);
  Wire.begin(doseguard::pins::I2C_SDA, doseguard::pins::I2C_SCL);

  pinMode(doseguard::pins::REED_SLOT_A1, INPUT_PULLUP);
  pinMode(doseguard::pins::REED_SLOT_A2, INPUT_PULLUP);
  pinMode(doseguard::pins::CONFIRM_BUTTON, INPUT_PULLUP);
  pinMode(doseguard::pins::LED_SLOT_A1, OUTPUT);
  pinMode(doseguard::pins::LED_SLOT_A2, OUTPUT);
  pinMode(doseguard::pins::BUZZER, OUTPUT);

  if (!rtc.begin()) {
    Serial.println("[DoseGuard] WARN: RTC module not detected on I2C 0x68.");
  } else if (!rtc.isrunning()) {
    rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
  }

  scale.begin(doseguard::pins::HX711_DT, doseguard::pins::HX711_SCK);
  scale.set_scale(HX711_CALIBRATION_FACTOR);
  scale.tare();

  controller.configureSlot("A1", DEFAULT_COMP_A1_UUID, "Vitamin D3", 10.0);
  controller.configureSlot("A2", DEFAULT_COMP_A2_UUID, "Magnesium B6", 12.4);

  doseguard::LocalSchedule morning;
  morning.scheduleId.assign(DEFAULT_SCHED_A1_UUID);
  morning.compartmentId.assign(DEFAULT_COMP_A1_UUID);
  morning.patientId.assign(DEFAULT_PATIENT_UUID);
  morning.slotCode.assign("A1");
  morning.hourUtc = 8;
  morning.minuteUtc = 0;
  morning.daysOfWeekMask = 0x7F;
  controller.addSchedule(morning);

  controller.tlsConfig().rootCaPem = DOSEGUARD_ROOT_CA_PEM;
  controller.tlsConfig().allowInsecureTestbed = doseguard::net::ALLOW_INSECURE_TESTBED_TLS;
  controller.setTransport(sendEventOverHttps);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.println("[DoseGuard] ESP32 smart pillbox initialized (use Serial CLI SET_API / SET_TOKEN).");
}

void loop() {
  const std::uint32_t nowMs = millis();

  if (WiFi.status() == WL_CONNECTED && !ntpSynced) {
    configTime(0, 0, doseguard::net::NTP_SERVER);
    struct tm timeinfo = {};
    if (getLocalTime(&timeinfo, 2000) && (timeinfo.tm_year + 1900) >= 2024) {
      rtc.adjust(DateTime(
          timeinfo.tm_year + 1900,
          timeinfo.tm_mon + 1,
          timeinfo.tm_mday,
          timeinfo.tm_hour,
          timeinfo.tm_min,
          timeinfo.tm_sec));
      ntpSynced = true;
    }
  }

  const DateTime dt = rtc.now();
  char isoNow[32];
  formatUtcIso(dt, isoNow, sizeof(isoNow));

  const bool scaleReady = scale.is_ready();
  if (scaleReady) {
    lastValidGrams = static_cast<double>(scale.get_units(1));
  }

  // 1. Drain BLE / Serial CLI commands safely (STOP triggers forced offline buffer flush)
  pollSerialCliBridge();
  controller.processPendingCommands(lastValidGrams);

  // 2. Maintain Wi-Fi connection in background and flush buffered events during idle
  controller.setWifiConnected(WiFi.status() == WL_CONNECTED);
  controller.tickMaintenance(nowMs, []() {
    WiFi.reconnect();
    return WiFi.status() == WL_CONNECTED;
  });

  if (controller.isSessionStopped()) {
    delay(50);
    return;
  }

  // 3. Evaluate local RTC schedule with idempotency deduplication & daysOfWeekMask
  if (controller.evaluateLocalSchedule(
          dt.year(), dt.month(), dt.day(), dt.hour(), dt.minute(), toIsoDayOfWeek(dt)) > 0) {
    syncHardwareIndicators();
  }

  // 4. Read reed switches (HIGH = lid opened, LOW = lid closed with magnet)
  const bool reedA1Open = (digitalRead(doseguard::pins::REED_SLOT_A1) == HIGH);
  const bool reedA2Open = (digitalRead(doseguard::pins::REED_SLOT_A2) == HIGH);

  if (reedA1Open && !prevReedA1Open) {
    controller.onCompartmentOpened("A1", lastValidGrams);
    syncHardwareIndicators();
  } else if (!reedA1Open && prevReedA1Open) {
    controller.beginStabilization("A1", nowMs);
  }

  if (reedA2Open && !prevReedA2Open) {
    controller.onCompartmentOpened("A2", lastValidGrams);
    syncHardwareIndicators();
  } else if (!reedA2Open && prevReedA2Open) {
    controller.beginStabilization("A2", nowMs);
  }

  prevReedA1Open = reedA1Open;
  prevReedA2Open = reedA2Open;

  // 5. Independent per-slot HX711 stabilization (only when scaleReady == true) + timeout fallback
  for (const char* slotCode : {"A1", "A2"}) {
    const auto* slot = controller.findSlot(slotCode);
    auto* stabPtr = controller.slotStabilizer(slotCode);
    if (slot && stabPtr && slot->awaitingStabilization) {
      if (scaleReady) {
        const auto stab = stabPtr->pushSample(lastValidGrams);
        if (stab.stabilized) {
          controller.onCompartmentClosedWithStabilizedMass(slotCode, stab, isoNow);
        }
      }
      controller.checkStabilizationTimeout(slotCode, nowMs, isoNow);
    }
  }

  // 6. Process explicit manual confirmation button strictly on falling edge (HIGH -> LOW)
  const bool btnHigh = (digitalRead(doseguard::pins::CONFIRM_BUTTON) == HIGH);
  if (controller.onConfirmButtonSample(btnHigh, nowMs, isoNow)) {
    syncHardwareIndicators();
    Serial.println("[DoseGuard] Manual intake confirmed via physical button.");
  }

  delay(20);
}
