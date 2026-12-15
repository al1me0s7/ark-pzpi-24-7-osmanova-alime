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
   * Validates that HTTPS connections supply a complete CA PEM certificate
   * (both BEGIN and END markers) unless the explicit testbed flag is enabled.
   */
  bool isValid() const {
    if (apiBaseUrl.empty()) {
      return false;
    }
    if (!isHttpsEndpoint()) {
      return allowInsecureTestbed;
    }
    if (rootCaPem != nullptr &&
        std::strstr(rootCaPem, "-----BEGIN CERTIFICATE-----") != nullptr &&
        std::strstr(rootCaPem, "-----END CERTIFICATE-----") != nullptr) {
      return true;
    }
    return allowInsecureTestbed;
  }
};

/**
 * Classifies an HTTP status code so permanent 4xx errors do not spin forever in the offline queue.
 */
inline TransportOutcome classifyHttpStatus(int statusCode) {
  if (statusCode >= 200 && statusCode < 300) {
    return TransportOutcome::OK;
  }
  if (statusCode == 401 || statusCode == 408 || statusCode == 429 || statusCode >= 500 || statusCode <= 0) {
    return TransportOutcome::RETRYABLE_ERROR;
  }
  return TransportOutcome::PERMANENT_CLIENT_ERROR;
}

} // namespace doseguard
