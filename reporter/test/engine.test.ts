import { describe, expect, it } from 'vitest';
import { scanUsage } from '../src/transcript';

const reply = (id: string, model: string, effort: string, perTurn?: string) =>
  JSON.stringify({ type: 'assistant', effort, ...(perTurn ? { perTurnEffort: perTurn } : {}), message: { id, model, usage: { input_tokens: 10, output_tokens: 5 } } });

describe('scanUsage: the model and effort a reply ran at', () => {
  it('takes the latest reply, preferring the effort set for that turn', () => {
    const text = [reply('a', 'claude-opus-5-5', 'xhigh'), reply('b', 'claude-opus-5-5', 'medium', 'max')].join('\n');
    expect(scanUsage(text)).toMatchObject({ model: 'claude-opus-5-5', effort: 'max' });
  });
  it('leaves effort out when the transcript has none', () => {
    const text = JSON.stringify({ type: 'assistant', message: { id: 'a', model: 'claude-opus-5-5', usage: { input_tokens: 1 } } });
    expect(scanUsage(text).effort).toBeUndefined();
  });
});
