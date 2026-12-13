import java.time.LocalTime;
import java.util.Objects;

/**
 * Refactored medication reminder module demonstrating three methods from Martin Fowler's
 * catalog: Add Parameter, Consolidate Conditional Expression, and Remove Setting Method.
 */
public final class MedicationReminderRefactored {

    public static final int DEFAULT_WINDOW_MINUTES = 10;
    private static final long SECONDS_PER_MINUTE = 60L;

    /**
     * Immutable compartment model after applying Remove Setting Method.
     * The compartment identifier is assigned once in the constructor and declared final.
     */
    public static final class PillCompartment {
        private final String compartmentCode;
        private final String medicationName;

        /**
         * Creates a validated pill compartment with an immutable code.
         *
         * @param compartmentCode unique non-blank compartment identifier
         * @param medicationName non-blank medication display name
         * @throws IllegalArgumentException if either argument is null or blank
         */
        public PillCompartment(String compartmentCode, String medicationName) {
            if (compartmentCode == null || compartmentCode.trim().isEmpty()) {
                throw new IllegalArgumentException("Compartment code must not be blank");
            }
            if (medicationName == null || medicationName.trim().isEmpty()) {
                throw new IllegalArgumentException("Medication name must not be blank");
            }
            this.compartmentCode = compartmentCode.trim();
            this.medicationName = medicationName.trim();
        }

        public String getCompartmentCode() {
            return compartmentCode;
        }

        public String getMedicationName() {
            return medicationName;
        }
    }

    /**
     * Checks whether a scheduled medication reminder falls within the notification window.
     *
     * <p>Applied refactoring: <b>Add Parameter</b> ({@code currentTime}) so the method
     * supports patient time zones and deterministic unit testing without hidden clock state.
     *
     * @param scheduledTime planned dose time (must not be {@code null})
     * @param currentTime reference local time of the patient (must not be {@code null})
     * @return {@code true} if the reminder is due within {@link #DEFAULT_WINDOW_MINUTES}
     */
    public boolean isReminderDue(LocalTime scheduledTime, LocalTime currentTime) {
        Objects.requireNonNull(scheduledTime, "Scheduled time must not be null");
        Objects.requireNonNull(currentTime, "Current time must not be null");
        long diffMinutes = Math.abs(
                (currentTime.toSecondOfDay() - scheduledTime.toSecondOfDay()) / SECONDS_PER_MINUTE);
        return diffMinutes <= DEFAULT_WINDOW_MINUTES;
    }

    /**
     * Determines whether an audible or push medication alert should be suppressed.
     *
     * <p>Applied refactoring: <b>Consolidate Conditional Expression</b> to combine three
     * separate checks with identical outcomes into a single self-documenting predicate.
     *
     * @param alreadyConfirmed whether the dose was already confirmed by the user
     * @param quietHoursActive whether quiet hours are currently enabled
     * @param compartmentEmpty whether the assigned pillbox compartment is empty
     * @return {@code true} if the alert should be suppressed
     */
    public boolean shouldSuppressAlert(
            boolean alreadyConfirmed,
            boolean quietHoursActive,
            boolean compartmentEmpty) {
        return isAlertBlocked(alreadyConfirmed, quietHoursActive, compartmentEmpty);
    }

    private boolean isAlertBlocked(
            boolean alreadyConfirmed,
            boolean quietHoursActive,
            boolean compartmentEmpty) {
        return alreadyConfirmed || quietHoursActive || compartmentEmpty;
    }
}
