import { describe, it, expect } from 'vitest';
import customResponses from "./custom-responses";

describe('better-custom-response', () => {
    it('either one of array and function', async () => {
        for (const customResponse of customResponses) {
            expect((customResponse.outputFunction !== undefined) !== (customResponse.outputArray !== undefined)).toBe(true);
        }
    });

    it('leaves built-in alias clocks to sushi-bot', () => {
        for (const text of ['moratime', 'moraclock', 'kcztime', 'kczclock', 'こおしいず時間']) {
            expect(customResponses.some(response => response.input.some(pattern => pattern.test(text)))).toBe(false);
        }
    });
});
