import { describe, expect, it } from 'vitest';
import { preChatThanks } from '../../src/modules/widget/service.js';

const cfg = (thanks) => ({ preChat: { thanks } });

describe('preChatThanks', () => {
  it('uses the first name, and reads well without one', () => {
    const t = 'Thanks {name}! We’ve got your details.';
    expect(preChatThanks(cfg(t), 'Ada Obi')).toBe('Thanks Ada! We’ve got your details.');
    expect(preChatThanks(cfg(t), '')).toBe('Thanks! We’ve got your details.');
    expect(preChatThanks(cfg('{name}, welcome!'), null)).toBe('welcome!');
    expect(preChatThanks(cfg(''), 'Ada')).toBe('');
  });
});
