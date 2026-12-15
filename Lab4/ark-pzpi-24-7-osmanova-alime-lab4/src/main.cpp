#include <Arduino.h>
#include <HTTPClient.h>
#include <RTClib.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include "HX711.h"

#include "config.hpp"
#include "pillbox_controller.hpp"

namespace {

constexpr const char* WIFI_SSID = "Wokwi-GUEST";
constexpr const char* WIFI_PASSWORD = "";
constexpr const char* DEVICE_JWT_TOKEN = "eyJhbGciOiJIUzI1NiJ9.device-demo-token";
constexpr float HX711_CALIBRATION_FACTOR = 420.0f;

// Example Root CA PEM placeholder (replace with production CA certificate)
constexpr const char* DOSEGUARD_ROOT_CA_PEM =
    "-----BEGIN CERTIFICATE-----\n"
    "MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAw\n"
    "-----END CERTIFICATE-----\n";

RTC_DS1307 rtc;
HX711 scale;
doseguard::PillboxController controller;

bool prevReedA1Open = false;
bool prevReedA2Open = false;
bool awaitingStabilization = false;
double lastValidGrams = 0.0;
char lastClosedSlot[8] = "A1";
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

bool sendEventOverHttps(const doseguard::TelemetryEvent& evt) {
  if (WiFi.status() != WL_CONNECTED || !controller.tlsConfig().isValid()) {
    return false;
  }

  WiFiClientSecure secureClient;
  if (controller.tlsConfig().allowInsecureTestbed) {
    secureClient.setInsecure();
  } else {
    secureClient.setCACert(controller.tlsConfig().rootCaPem);
  }

  HTTPClient http;
  std::string url = controller.tlsConfig().apiBaseUrl.data;
  std::string payload;
  bool usePatch = false;

  if (evt.kind == doseguard::EventKind::SCHEDULE_TRIGGERED) {
    url += "/intake-events/schedule";
    payload = doseguard::JsonContractSerializer::toSchedulePayload(evt);
  } else if (evt.kind == doseguard::EventKind::MANUAL_CONFIRMED) {
    url += "/intake-events/";
    url += evt.eventId.data;
    url += "/confirm";
    payload = doseguard::JsonContractSerializer::toConfirmPayload(evt);
    usePatch = true;
  } else {
    url += "/intake-events/";
    url += evt.eventId.data;
    url += "/telemetry";
    payload = doseguard::JsonContractSerializer::toTelemetryPayload(evt);
    usePatch = true;
  }

  http.setTimeout(doseguard::net::HTTP_TIMEOUT_MS);
  if (!http.begin(secureClient, url.c_str())) {
    return false;
  }
  http.addHeader("Content-Type", "application/json");
  if (controller.tlsConfig().hasAuthToken()) {
    std::string authHeader = "Bearer ";
    authHeader += controller.tlsConfig().bearerToken.data;
    http.addHeader("Authorization", authHeader.c_str());
  }

  const int code = usePatch ? http.PATCH(payload.c_str()) : http.POST(payload.c_str());
  if (code >= 200 && code < 300 && evt.kind == doseguard::EventKind::SCHEDULE_TRIGGERED) {
    const String respBody = http.getString();
    char serverEventId[doseguard::limits::MAX_TEXT_LEN] = {};
    if (doseguard::JsonContractSerializer::extractServerEventId(
            respBody.c_str(), serverEventId, sizeof(serverEventId))) {
      controller.setActiveEventId(serverEventId);
    }
  }
  http.end();
  return (code >= 200 && code < 300);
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

  rtc.begin();
  scale.begin(doseguard::pins::HX711_DT, doseguard::pins::HX711_SCK);
  scale.set_scale(HX711_CALIBRATION_FACTOR);
  scale.tare();

  controller.configureSlot("A1", "comp-a1", "Vitamin D3", 10.0);
  controller.configureSlot("A2", "comp-a2", "Magnesium B6", 12.4);

  doseguard::LocalSchedule morning;
  morning.scheduleId.assign("sched-morning-a1");
  morning.compartmentId.assign("comp-a1");
  morning.patientId.assign("patient-01");
  morning.slotCode.assign("A1");
  morning.hourUtc = 8;
  morning.minuteUtc = 0;
  controller.addSchedule(morning);

  controller.tlsConfig().rootCaPem = DOSEGUARD_ROOT_CA_PEM;
  controller.tlsConfig().bearerToken.assign(DEVICE_JWT_TOKEN);
  controller.tlsConfig().allowInsecureTestbed = doseguard::net::ALLOW_INSECURE_TESTBED_TLS;
  controller.setTransport(sendEventOverHttps);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.println("[DoseGuard] ESP32 smart pillbox initialized.");
}

void loop() {
  const std::uint32_t nowMs = millis();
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

  // 3. Evaluate local DS3231 schedule with idempotency deduplication
  if (controller.evaluateLocalSchedule(dt.year(), dt.month(), dt.day(), dt.hour(), dt.minute()) > 0) {
    syncHardwareIndicators();
  }

  // 4. Read reed switches (HIGH = lid opened, LOW = lid closed with magnet)
  const bool reedA1Open = (digitalRead(doseguard::pins::REED_SLOT_A1) == HIGH);
  const bool reedA2Open = (digitalRead(doseguard::pins::REED_SLOT_A2) == HIGH);

  if (reedA1Open && !prevReedA1Open) {
    controller.onCompartmentOpened("A1", lastValidGrams);
  } else if (!reedA1Open && prevReedA1Open) {
    awaitingStabilization = true;
    std::strncpy(lastClosedSlot, "A1", sizeof(lastClosedSlot) - 1);
    controller.stabilizer().resetWindow();
  }

  if (reedA2Open && !prevReedA2Open) {
    controller.onCompartmentOpened("A2", lastValidGrams);
  } else if (!reedA2Open && prevReedA2Open) {
    awaitingStabilization = true;
    std::strncpy(lastClosedSlot, "A2", sizeof(lastClosedSlot) - 1);
    controller.stabilizer().resetWindow();
  }

  prevReedA1Open = reedA1Open;
  prevReedA2Open = reedA2Open;

  // 5. Stabilize HX711 weight reading ONLY when scale.is_ready() is true (never feed synthetic 0.0)
  if (awaitingStabilization && scaleReady) {
    const auto stab = controller.stabilizer().pushSample(lastValidGrams);
    if (stab.stabilized) {
      controller.onCompartmentClosedWithStabilizedMass(lastClosedSlot, stab, isoNow);
      awaitingStabilization = false;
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
