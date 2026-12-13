import java.time.LocalTime;

/**
 * Legacy medication reminder module prior to applying Fowler's refactoring methods:
 * Add Parameter, Consolidate Conditional Expression, and Remove Setting Method.
 */
public final class MedicationReminderLegacy {

    private static final int DEFAULT_WINDOW_MINUTES = 10;

    /**
     * Mutable compartment model with an unnecessary setter for an immutable identifier.
     */
    public static final class PillCompartment {
        private String compartmentCode;
        private String medicationName;

        public PillCompartment(String compartmentCode, String medicationName) {
            this.compartmentCode = compartmentCode;
            this.medicationName = medicationName;
        }

        public String getCompartmentCode() {
            return compartmentCode;
        }

        // Problem (Remove Setting Method): identifier should never change after creation
        public void setCompartmentCode(String compartmentCode) {
            this.compartmentCode = compartmentCode;
        }

        public String getMedicationName() {
            return medicationName;
        }
    }

    /**
     * Problem (Add Parameter): method cannot evaluate arbitrary patient time zones or test clocks
     * because the reference time is hardcoded to system LocalTime.now().
     */
    public boolean isReminderDue(LocalTime scheduledTime) {
        LocalTime now = LocalTime.now();
        long diffMinutes = Math.abs(
                (now.toSecondOfDay() - scheduledTime.toSecondOfDay()) / 60L);
        return diffMinutes <= DEFAULT_WINDOW_MINUTES;
    }

    /**
     * Problem (Consolidate Conditional Expression): multiple separate conditional branches
     * lead to the exact same return value, obscuring the unified business rule.
     */
    public boolean shouldSuppressAlert(
            boolean alreadyConfirmed,
            boolean quietHoursActive,
            boolean compartmentEmpty) {
        if (alreadyConfirmed) {
            return true;
        }
        if (quietHoursActive) {
            return true;
        }
        if (compartmentEmpty) {
            return true;
        }
        return false;
    }
}
