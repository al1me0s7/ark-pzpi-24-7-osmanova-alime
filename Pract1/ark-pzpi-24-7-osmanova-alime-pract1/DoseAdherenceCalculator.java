import java.util.List;
import java.util.Locale;
import java.util.Objects;

/**
 * Calculates medication schedule adherence metrics from recorded dose events.
 *
 * <p>Demonstrates Oracle Java Code Conventions and Google Java Style Guide:
 * explicit imports, named constants, 4-space indentation, K&amp;R braces,
 * Javadoc comments, input validation, and single-responsibility methods.
 */
public final class DoseAdherenceCalculator {

    public static final int DEFAULT_GRACE_PERIOD_MINUTES = 15;
    public static final double HIGH_ADHERENCE_THRESHOLD_PERCENT = 80.0;
    public static final double MODERATE_ADHERENCE_THRESHOLD_PERCENT = 50.0;
    private static final double PERCENT_MULTIPLIER = 100.0;
    private static final double ROUNDING_FACTOR = 10.0;

    /**
     * Classification of patient adherence level based on timely dose percentage.
     */
    public enum AdherenceLevel {
        HIGH,
        MODERATE,
        LOW
    }

    /**
     * Immutable representation of a single scheduled medication dose event.
     */
    public static final class DoseEvent {
        private final boolean confirmed;
        private final int delayMinutes;

        /**
         * Creates a validated dose event.
         *
         * @param confirmed whether the user explicitly confirmed taking the dose
         * @param delayMinutes delay in minutes from the scheduled time (must be non-negative)
         * @throws IllegalArgumentException if {@code delayMinutes} is negative
         */
        public DoseEvent(boolean confirmed, int delayMinutes) {
            if (delayMinutes < 0) {
                throw new IllegalArgumentException(
                        "Delay in minutes must not be negative: " + delayMinutes);
            }
            this.confirmed = confirmed;
            this.delayMinutes = delayMinutes;
        }

        public boolean isConfirmed() {
            return confirmed;
        }

        public int getDelayMinutes() {
            return delayMinutes;
        }

        /**
         * Checks whether the dose was confirmed within the allowed grace period.
         *
         * @param gracePeriodMinutes maximum allowed delay in minutes
         * @return {@code true} if confirmed on time, {@code false} otherwise
         */
        public boolean isTimely(int gracePeriodMinutes) {
            return confirmed && delayMinutes <= gracePeriodMinutes;
        }
    }

    /**
     * Calculates the percentage of doses confirmed within the allowed grace period.
     *
     * @param events list of scheduled dose events (must not be {@code null})
     * @param gracePeriodMinutes maximum allowed delay in minutes (must be non-negative)
     * @return adherence percentage rounded to one decimal place (0.0 to 100.0)
     * @throws NullPointerException if {@code events} or any element is {@code null}
     * @throws IllegalArgumentException if {@code gracePeriodMinutes} is negative
     */
    public double calculateAdherencePercent(List<DoseEvent> events, int gracePeriodMinutes) {
        Objects.requireNonNull(events, "Dose event list must not be null");
        validateGracePeriod(gracePeriodMinutes);

        if (events.isEmpty()) {
            return 0.0;
        }

        int timelyCount = countTimelyDoses(events, gracePeriodMinutes);
        double rawPercent = (timelyCount * PERCENT_MULTIPLIER) / events.size();
        return roundToOneDecimal(rawPercent);
    }

    /**
     * Classifies an adherence percentage into a qualitative adherence level.
     *
     * @param adherencePercent calculated adherence percentage
     * @return corresponding {@link AdherenceLevel}
     * @throws IllegalArgumentException if {@code adherencePercent} is outside [0.0, 100.0]
     */
    public AdherenceLevel classifyAdherence(double adherencePercent) {
        if (adherencePercent < 0.0 || adherencePercent > PERCENT_MULTIPLIER) {
            throw new IllegalArgumentException(
                    "Adherence percentage must be between 0.0 and 100.0: " + adherencePercent);
        }

        if (adherencePercent >= HIGH_ADHERENCE_THRESHOLD_PERCENT) {
            return AdherenceLevel.HIGH;
        }
        if (adherencePercent >= MODERATE_ADHERENCE_THRESHOLD_PERCENT) {
            return AdherenceLevel.MODERATE;
        }
        return AdherenceLevel.LOW;
    }

    /**
     * Builds a formatted adherence summary for a specific patient using the default grace period.
     *
     * @param patientName non-blank display name of the patient
     * @param events list of scheduled dose events
     * @return formatted summary string
     * @throws IllegalArgumentException if {@code patientName} is null or blank
     */
    public String formatPatientSummary(String patientName, List<DoseEvent> events) {
        if (patientName == null || patientName.trim().isEmpty()) {
            throw new IllegalArgumentException("Patient name must not be null or blank");
        }

        double adherencePercent = calculateAdherencePercent(events, DEFAULT_GRACE_PERIOD_MINUTES);
        AdherenceLevel level = classifyAdherence(adherencePercent);
        return String.format(
                Locale.ROOT,
                "%s: %.1f%% (%s)",
                patientName.trim(),
                adherencePercent,
                level.name());
    }

    private int countTimelyDoses(List<DoseEvent> events, int gracePeriodMinutes) {
        int timelyCount = 0;
        for (DoseEvent event : events) {
            Objects.requireNonNull(event, "Dose event element must not be null");
            if (event.isTimely(gracePeriodMinutes)) {
                timelyCount++;
            }
        }
        return timelyCount;
    }

    private void validateGracePeriod(int gracePeriodMinutes) {
        if (gracePeriodMinutes < 0) {
            throw new IllegalArgumentException(
                    "Grace period must not be negative: " + gracePeriodMinutes);
        }
    }

    private double roundToOneDecimal(double value) {
        return Math.round(value * ROUNDING_FACTOR) / ROUNDING_FACTOR;
    }
}
