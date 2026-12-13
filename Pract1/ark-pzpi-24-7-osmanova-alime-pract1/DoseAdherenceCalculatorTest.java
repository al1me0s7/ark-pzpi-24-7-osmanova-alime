import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Unit tests for {@link DoseAdherenceCalculator} following the Arrange-Act-Assert pattern.
 *
 * <p>Verifies adherence percentage calculation, boundary classification, input validation,
 * and behavioral equivalence with {@link DoseAdherenceBad} on valid inputs.
 */
public final class DoseAdherenceCalculatorTest {

    private final DoseAdherenceCalculator calculator = new DoseAdherenceCalculator();

    public static void main(String[] args) {
        DoseAdherenceCalculatorTest suite = new DoseAdherenceCalculatorTest();
        suite.testAllTimelyDosesReturnHundredPercent();
        suite.testMixedDosesCalculateExpectedPercentage();
        suite.testEmptyScheduleReturnsZero();
        suite.testAdherenceLevelBoundaries();
        suite.testNegativeGracePeriodThrowsException();
        suite.testNullEventsThrowException();
        suite.testBlankPatientNameThrowsException();
        suite.testEquivalenceWithUnformattedVersion();
        System.out.println("All 8 DoseAdherenceCalculator tests passed.");
    }

    public void testAllTimelyDosesReturnHundredPercent() {
        List<DoseAdherenceCalculator.DoseEvent> events = Arrays.asList(
                new DoseAdherenceCalculator.DoseEvent(true, 0),
                new DoseAdherenceCalculator.DoseEvent(true, 10),
                new DoseAdherenceCalculator.DoseEvent(true, 15));

        double percent = calculator.calculateAdherencePercent(
                events, DoseAdherenceCalculator.DEFAULT_GRACE_PERIOD_MINUTES);

        assertEquals(100.0, percent, "All timely doses must yield 100.0%");
    }

    public void testMixedDosesCalculateExpectedPercentage() {
        List<DoseAdherenceCalculator.DoseEvent> events = Arrays.asList(
                new DoseAdherenceCalculator.DoseEvent(true, 5),
                new DoseAdherenceCalculator.DoseEvent(true, 25),
                new DoseAdherenceCalculator.DoseEvent(false, 0));

        double percent = calculator.calculateAdherencePercent(events, 15);

        assertEquals(33.3, percent, "One of three timely doses must yield 33.3%");
    }

    public void testEmptyScheduleReturnsZero() {
        double percent = calculator.calculateAdherencePercent(Collections.emptyList(), 15);
        assertEquals(0.0, percent, "Empty schedule must yield 0.0%");
    }

    public void testAdherenceLevelBoundaries() {
        assertEquals(
                DoseAdherenceCalculator.AdherenceLevel.HIGH,
                calculator.classifyAdherence(80.0),
                "80.0% must classify as HIGH");
        assertEquals(
                DoseAdherenceCalculator.AdherenceLevel.MODERATE,
                calculator.classifyAdherence(50.0),
                "50.0% must classify as MODERATE");
        assertEquals(
                DoseAdherenceCalculator.AdherenceLevel.LOW,
                calculator.classifyAdherence(49.9),
                "49.9% must classify as LOW");
    }

    public void testNegativeGracePeriodThrowsException() {
        boolean threw = false;
        try {
            calculator.calculateAdherencePercent(Collections.emptyList(), -1);
        } catch (IllegalArgumentException expected) {
            threw = true;
        }
        assertTrue(threw, "Negative grace period must throw IllegalArgumentException");
    }

    public void testNullEventsThrowException() {
        boolean threw = false;
        try {
            calculator.calculateAdherencePercent(null, 15);
        } catch (NullPointerException expected) {
            threw = true;
        }
        assertTrue(threw, "Null event list must throw NullPointerException");
    }

    public void testBlankPatientNameThrowsException() {
        boolean threw = false;
        try {
            calculator.formatPatientSummary("   ", Collections.emptyList());
        } catch (IllegalArgumentException expected) {
            threw = true;
        }
        assertTrue(threw, "Blank patient name must throw IllegalArgumentException");
    }

    public void testEquivalenceWithUnformattedVersion() {
        List<int[]> rawEvents = Arrays.asList(
                new int[] {1, 5},
                new int[] {1, 15},
                new int[] {1, 30},
                new int[] {0, 0});
        List<DoseAdherenceCalculator.DoseEvent> typedEvents = Arrays.asList(
                new DoseAdherenceCalculator.DoseEvent(true, 5),
                new DoseAdherenceCalculator.DoseEvent(true, 15),
                new DoseAdherenceCalculator.DoseEvent(true, 30),
                new DoseAdherenceCalculator.DoseEvent(false, 0));

        String legacyResult = DoseAdherenceBad.rep("Olena", rawEvents);
        String cleanResult = calculator.formatPatientSummary("Olena", typedEvents);

        assertEquals(legacyResult, cleanResult, "Formatted version must preserve behavior");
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
}
