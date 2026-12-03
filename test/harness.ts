/**
 * Tiny zero-dependency test harness so the suite runs with `tsx` directly.
 */

type TestFn = () => void | Promise<void>;

interface RegisteredTest {
    name: string;
    fn: TestFn;
}

const tests: RegisteredTest[] = [];

export function test(name: string, fn: TestFn): void {
    tests.push({ name, fn });
}

export function assertTrue(condition: unknown, message?: string): asserts condition {
    if (!condition) {
        throw new Error(message || "Expected condition to be true");
    }
}

export function assertFalse(condition: unknown, message?: string): void {
    if (condition) {
        throw new Error(message || "Expected condition to be false");
    }
}

export function assertEqual<T>(actual: T, expected: T, message?: string): void {
    if (actual !== expected) {
        throw new Error((message || "Values differ") + ` (actual: ${String(actual)}, expected: ${String(expected)})`);
    }
}

export function assertDeepEqual(actual: unknown, expected: unknown, message?: string): void {
    const stable = (value: unknown) => JSON.stringify(value, (key, inner) => {
        // Audio nodes contain circular context references; compare them by name.
        if (inner && typeof inner === "object" && "context" in inner && typeof (inner as any).connect === "function") {
            return `[AudioNode:${(inner as any).name || (inner as any).constructor.name}]`;
        }
        return inner;
    });
    const a = stable(actual);
    const e = stable(expected);
    if (a !== e) {
        throw new Error((message || "Arrays/objects differ") + ` (actual: ${a}, expected: ${e})`);
    }
}

export function assertThrows(fn: () => unknown, expectedType?: Function, message?: string): void {
    let threw = false;
    let error: unknown;
    try {
        fn();
    }
    catch (e) {
        threw = true;
        error = e;
    }
    if (!threw) {
        throw new Error(message || "Expected function to throw, but it did not");
    }
    if (expectedType && !(error instanceof expectedType)) {
        throw new Error(`Expected ${expectedType.name}, got ${(error as Error).constructor.name}: ${(error as Error).message}`);
    }
}

/** Cast helper for test code that intentionally crosses mock/real type boundaries. */
export function asAny<T>(value: T): any {
    return value as unknown as any;
}

export async function runAll(): Promise<number> {
    let passed = 0;
    const failures: { name: string; error: unknown }[] = [];

    for (const registered of tests) {
        try {
            await registered.fn();
            console.log("  PASS  " + registered.name);
            passed++;
        }
        catch (error) {
            console.error("  FAIL  " + registered.name);
            failures.push({ name: registered.name, error });
        }
    }

    console.log(`\n${passed} passed, ${failures.length} failed, ${tests.length} total`);
    if (failures.length > 0) {
        for (const failure of failures) {
            console.error("\n--- Failure: " + failure.name + " ---");
            console.error(failure.error);
        }
        process.exitCode = 1;
    }
    return failures.length;
}
