#pragma once

#include <cstddef>
#include <cstdint>

namespace doseguard {

// Hardware GPIO pin assignments for ESP32 DevKitC v4
namespace pins {
constexpr int REED_SLOT_A1 = 14;
constexpr int REED_SLOT_A2 = 27;
constexpr int LED_SLOT_A1 = 26;   // Wired via 220 Ohm current-limiting resistor
constexpr int LED_SLOT_A2 = 25;   // Wired via 220 Ohm current-limiting resistor
constexpr int BUZZER = 33;
constexpr int CONFIRM_BUTTON = 32; // Active-low INPUT_PULLUP (falling edge HIGH -> LOW)
constexpr int HX711_DT = 18;
constexpr int HX711_SCK = 19;
constexpr int I2C_SDA = 21;        // External RTC (DS3231 hardware / DS1307 Wokwi 0x68)
constexpr int I2C_SCL = 22;
} // namespace pins

// Domain and timing thresholds (zero magic numbers)
namespace limits {
constexpr std::size_t MAX_SLOTS = 4;
constexpr std::size_t MAX_SCHEDULES = 16;
constexpr std::size_t MAX_FIRED_KEYS = 32;
constexpr std::size_t MAX_OFFLINE_EVENTS = 64;
constexpr std::size_t MAX_BLE_COMMANDS = 16;
constexpr std::size_t MAX_TEXT_LEN = 96;

constexpr std::size_t STABILIZATION_SAMPLE_COUNT = 5;
constexpr double STABILIZATION_MAX_SPREAD_GRAMS = 0.05;
constexpr double MASS_DETECTION_THRESHOLD_GRAMS = 0.10;
constexpr double LED_SERIES_RESISTOR_OHMS = 220.0;

constexpr std::uint32_t BUTTON_DEBOUNCE_MS = 50;
constexpr std::uint32_t STABILIZATION_TIMEOUT_MS = 10000;
constexpr std::uint32_t WIFI_RECONNECT_INTERVAL_MS = 5000;
constexpr std::uint32_t IDLE_RESEND_INTERVAL_MS = 3000;
constexpr std::uint32_t BUZZER_PULSE_MS = 250;
constexpr std::uint16_t DEFAULT_GRACE_PERIOD_MIN = 15;
} // namespace limits

// Network and security defaults
namespace net {
constexpr const char* DEFAULT_API_BASE_URL = "https://api.doseguard.local/api/v1";
constexpr const char* NTP_SERVER = "pool.ntp.org";
constexpr bool ALLOW_INSECURE_TESTBED_TLS = false;
constexpr std::uint16_t HTTP_TIMEOUT_MS = 5000;
} // namespace net

} // namespace doseguard
