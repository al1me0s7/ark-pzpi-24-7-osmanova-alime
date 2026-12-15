#pragma once

#include <cmath>
#include <cstddef>
#include "config.hpp"

namespace doseguard {

struct StabilizationResult {
  bool stabilized = false;
  double meanGrams = 0.0;
  double spreadGrams = 0.0;
  double stdDevGrams = 0.0;
  double deltaFromBaselineGrams = 0.0;
  bool significantRemovalDetected = false;
};

/**
 * Computes stabilized mass readings from the HX711 weight platform after lid closure.
 * Rejects transient spikes caused by hand contact during compartment opening.
 */
class WeightStabilizer {
public:
  void setBaseline(double grams) {
    baselineGrams_ = grams;
    resetWindow();
  }

  double baseline() const { return baselineGrams_; }

  void resetWindow() {
    count_ = 0;
    writeIdx_ = 0;
  }

  StabilizationResult pushSample(double readingGrams) {
    samples_[writeIdx_] = readingGrams;
    writeIdx_ = (writeIdx_ + 1) % limits::STABILIZATION_SAMPLE_COUNT;
    if (count_ < limits::STABILIZATION_SAMPLE_COUNT) {
      ++count_;
    }

    StabilizationResult res;
    if (count_ < limits::STABILIZATION_SAMPLE_COUNT) {
      res.stabilized = false;
      return res;
    }

    double minVal = samples_[0];
    double maxVal = samples_[0];
    double sum = 0.0;
    for (std::size_t i = 0; i < limits::STABILIZATION_SAMPLE_COUNT; ++i) {
      const double v = samples_[i];
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
      sum += v;
    }

    const double mean = sum / static_cast<double>(limits::STABILIZATION_SAMPLE_COUNT);
    double sqSum = 0.0;
    for (std::size_t i = 0; i < limits::STABILIZATION_SAMPLE_COUNT; ++i) {
      const double diff = samples_[i] - mean;
      sqSum += diff * diff;
    }
    const double stdDev = std::sqrt(sqSum / static_cast<double>(limits::STABILIZATION_SAMPLE_COUNT));
    const double spread = maxVal - minVal;

    res.meanGrams = mean;
    res.spreadGrams = spread;
    res.stdDevGrams = stdDev;
    res.stabilized = (spread <= limits::STABILIZATION_MAX_SPREAD_GRAMS);

    if (res.stabilized) {
      res.deltaFromBaselineGrams = mean - baselineGrams_;
      // Negative delta of at least MASS_DETECTION_THRESHOLD_GRAMS indicates tablet removal
      res.significantRemovalDetected =
          (res.deltaFromBaselineGrams <= -limits::MASS_DETECTION_THRESHOLD_GRAMS);
    }

    return res;
  }

private:
  double baselineGrams_ = 0.0;
  double samples_[limits::STABILIZATION_SAMPLE_COUNT] = {};
  std::size_t count_ = 0;
  std::size_t writeIdx_ = 0;
};

} // namespace doseguard
