#pragma once

#include <cstring>
#include "config.hpp"
#include "domain_types.hpp"

namespace doseguard {

struct TlsConfig {
  FixedString apiBaseUrl;
  FixedString bearerToken;
  const char* rootCaPem = nullptr;
  bool allowInsecureTestbed = net::ALLOW_INSECURE_TESTBED_TLS;

  TlsConfig() : apiBaseUrl(net::DEFAULT_API_BASE_URL) {}

  bool hasAuthToken() const { return !bearerToken.empty(); }

  bool isHttpsEndpoint() const {
    return std::strncmp(apiBaseUrl.data, "https://", 8) == 0;
  }

  /**
   * Validates that HTTPS connections supply a CA PEM certificate unless
   * the explicit insecure testbed flag is enabled for local simulation.
   */
  bool isValid() const {
    if (apiBaseUrl.empty()) {
      return false;
    }
    if (!isHttpsEndpoint()) {
      return allowInsecureTestbed;
    }
    if (rootCaPem != nullptr && std::strstr(rootCaPem, "BEGIN CERTIFICATE") != nullptr) {
      return true;
    }
    return allowInsecureTestbed;
  }
};

} // namespace doseguard
