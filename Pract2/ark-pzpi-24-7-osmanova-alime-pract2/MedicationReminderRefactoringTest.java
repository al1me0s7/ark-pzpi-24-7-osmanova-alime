import java.lang.reflect.Method;
import java.time.LocalTime;

/**
 * Behavioral equivalence and contract tests for {@link MedicationReminderRefactored}.
 *
 * <p>Verifies all three applied refactorings: Add Parameter, Consolidate Conditional Expression,
 * and Remove Setting Method.
 */
public final class MedicationReminderRefactoringTest {

    private final MedicationReminderLegacy legacy = new MedicationReminderLegacy();
    private final MedicationReminderRefactored refactored = new MedicationReminderRefactored();

    public static void main(String[] args) {
        MedicationReminderRefactoringTest suite = new MedicationReminderRefactoringTest();
        suite.testAddParameterInsideWindowReturnsTrue();
        suite.testAddParameterOutsideWindowReturnsFalse();
        suite.testAddParameterNullTimeThrowsException();
        suite.testConsolidateConditionalMatchesLegacyAllCombinations();
        suite.testRemoveSettingMethodPreservesInitialCode();
        suite.testRemoveSettingMethodHasNoPublicSetter();
        suite.testCompartmentRejectsBlankCode();
        suite.testEquivalenceAtSystemCurrentTime();
        System.out.println("All 8 MedicationReminderRefactoring tests passed.");
    }

    public void testAddParameterInsideWindowReturnsTrue() {
        LocalTime scheduled = LocalTime.of(8, 0);
        LocalTime patientTime = LocalTime.of(8, 8);
        assertTrue(
                refactored.isReminderDue(scheduled, patientTime),
                "8-minute difference must be within 10-minute window");
    }

    public void testAddParameterOutsideWindowReturnsFalse() {
        LocalTime scheduled = LocalTime.of(8, 0);
        LocalTime patientTime = LocalTime.of(8, 25);
        assertFalse(
                refactored.isReminderDue(scheduled, patientTime),
                "25-minute difference must be outside 10-minute window");
    }

    public void testAddParameterNullTimeThrowsException() {
        boolean threw = false;
        try {
            refactored.isReminderDue(LocalTime.of(9, 0), null);
        } catch (NullPointerException expected) {
            threw = true;
        }
        assertTrue(threw, "Null currentTime must throw NullPointerException");
    }

    public void testConsolidateConditionalMatchesLegacyAllCombinations() {
        boolean[] flags = {false, true};
        for (boolean confirmed : flags) {
            for (boolean quiet : flags) {
                for (boolean empty : flags) {
                    boolean expected = legacy.shouldSuppressAlert(confirmed, quiet, empty);
                    boolean actual = refactored.shouldSuppressAlert(confirmed, quiet, empty);
                    assertEquals(
                            expected,
                            actual,
                            "Mismatch for (" + confirmed + ", " + quiet + ", " + empty + ")");
                }
            }
        }
    }

    public void testRemoveSettingMethodPreservesInitialCode() {
        MedicationReminderRefactored.PillCompartment compartment =
                new MedicationReminderRefactored.PillCompartment("A-01", "Vitamin D3");
        assertEquals("A-01", compartment.getCompartmentCode(), "Code must match constructor value");
        assertEquals("Vitamin D3", compartment.getMedicationName(), "Name must match constructor value");
    }

    public void testRemoveSettingMethodHasNoPublicSetter() {
        for (Method method : MedicationReminderRefactored.PillCompartment.class.getMethods()) {
            if ("setCompartmentCode".equals(method.getName())) {
                throw new AssertionError("setCompartmentCode must be removed after refactoring");
            }
        }
    }

    public void testCompartmentRejectsBlankCode() {
        boolean threw = false;
        try {
            new MedicationReminderRefactored.PillCompartment("   ", "Aspirin");
        } catch (IllegalArgumentException expected) {
            threw = true;
        }
        assertTrue(threw, "Blank compartment code must throw IllegalArgumentException");
    }

    public void testEquivalenceAtSystemCurrentTime() {
        LocalTime now = LocalTime.now().withSecond(0).withNano(0);
        boolean legacyDue = legacy.isReminderDue(now);
        boolean refactoredDue = refactored.isReminderDue(now, now);
        assertEquals(legacyDue, refactoredDue, "Current-time evaluation must match legacy behavior");
    }

    private static void assertEquals(Object expected, Object actual, String message) {
        if (expected == null ? actual != null : !expected.equals(actual)) {
            throw new AssertionError(message + " (expected=" + expected + ", actual=" + actual + ")");
        }
    }

    private static void assertTrue(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    private static void assertFalse(boolean condition, String message) {
        if (condition) {
            throw new AssertionError(message);
        }
    }
}
