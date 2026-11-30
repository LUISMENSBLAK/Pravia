import { describe, expect, it } from 'vitest';
import { nextAssistantRetry, verifyAssistantRetry } from './assistantRetry';

describe('reintento del mismo turno', () => {
  it('renueva sólo un intento recuperable y vincula el token al mensaje original', () => {
    const secret = 'fixture';
    const token = nextAssistantRetry('AI_PROVIDER_INCOMPLETE', 'msg-a', 0, secret);
    expect(token).toBe(nextAssistantRetry('AI_PROVIDER_INCOMPLETE', 'msg-a', 0, secret));
    expect(verifyAssistantRetry(token, 'msg-a', secret)).toBe(1);
    expect(verifyAssistantRetry(token, 'msg-b', secret)).toBe(0);
    expect(nextAssistantRetry('AI_REQUEST_IN_PROGRESS', 'msg-a', 0, secret)).toBeUndefined();
    expect(nextAssistantRetry('AI_PROVIDER_INCOMPLETE', 'msg-a', 3, secret)).toBeUndefined();
  });
});
