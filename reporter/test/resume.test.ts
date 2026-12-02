import { describe, expect, it } from 'vitest';
import { resumeCommand, resumePrompt, safeLoopName } from '../src/resume';

describe('resume', () => {
  it('builds the prompt from a safe loop name', () => {
    expect(safeLoopName('Opt "loop" & rm -rf %PATH% ^x')).toBe('Opt loop rm -rf PATH x');
    const prompt = resumePrompt({ name: 'Optimize loop', cadenceSeconds: 1800 });
    expect(prompt).toMatch(/^\/loop 30m Carry on the Agent Manager loop named Optimize loop/);
    expect(prompt).not.toMatch(/["%^&|<>]/);
  });

  it('opens the session in its own folder on Windows, and nothing for an odd session id', () => {
    const c = resumeCommand({ sessionId: '91439573-c024-4665-8b04-85ac233e290c', cwd: 'C:\\repos\\game' }, '/loop 30m go', 'win32');
    expect(c?.args[0]).toBe('/d /c start "Loop" /D "C:\\repos\\game" claude --resume 91439573-c024-4665-8b04-85ac233e290c "/loop 30m go"');
    expect(resumeCommand({ sessionId: 'x & calc', cwd: 'C:\\' }, 'p', 'win32')).toBeNull();
    expect(resumeCommand({ sessionId: '91439573-c024', cwd: '/home' }, 'p', 'linux')).toBeNull();
  });
});
