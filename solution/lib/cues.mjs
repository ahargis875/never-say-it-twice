// Deterministic detection of decisions said in passing. Deliberately a bit
// eager: the remember skill decides whether it is really a lasting rule.

const STRONG = [
  ['from now on', /\bfrom now on\b/i],
  ['going forward', /\bgoing forward\b/i],
  ['from here on', /\bfrom here on\b/i],
  ['in future', /\bin (the )?future\b/i],
  ['we agreed', /\bwe(?:'ve| have)? (agreed|decided|settled)\b/i],
  ['the team decided', /\b(team|we|they|[A-Z][a-z]+) (decided|agreed)\b/],
  ['always', /\balways\b/i],
  ['never', /\bnever\b/i],
  ['until', /\buntil\b|\btill\b/i],
  ['leave … alone', /\b(leave|keep)\b.{1,60}\balone\b/i],
  ["don't touch", /\b(don'?t|do not|never)\s+(touch|edit|modify|change|use|run|commit|push|call|import|add)\b/i],
  ['instead of', /\binstead of\b|\brather than\b/i],
  ['use X, not Y', /\buse\s+`?[\w@./:-]+`?\s*(,|—|-)?\s*not\s+`?[\w@./:-]+/i],
  ['X said', /\b([A-Z][a-z]+|the [a-z]+ team)\s+(said|says|wants|asked|prefers|insists)\b/],
  ['per X', /\bper\s+([A-Z][a-z]+|the [a-z]+ team)\b/],
  ['the rule is', /\b(the rule is|our (convention|policy|standard) is|house style)\b/i],
  ['make sure to', /\bmake sure (to|you|we)\b/i],
  ['remember', /\bremember (that|to)\b|\bkeep in mind\b|\bnote that\b/i],
  ['for now', /\bfor now\b|\buntil (further notice|i say so)\b|\btemporar(y|ily)\b/i],
  ['actually', /\bactually,?\s+(use|it'?s|we|make|let'?s|port|the)\b/i],
  ['no X / stop X', /(^|[.!;]\s+)(no|stop)\s+(more\s+)?[a-z-]+(ing|s)?\b/i],
  ['prefer', /\bwe prefer\b|\bprefer\s+`?\w+`?\s+(over|to)\b/i],
];

const WEAK = [
  ["don't", /\b(don'?t|do not)\b/i],
  ["let's", /\blet'?s\b/i],
  ['because', /\bbecause\b|\bsince the\b/i],
  ['should', /\b(we|you) (should|must|need to)\b/i],
];

const ATTRIBUTION = [
  /\b([A-Z][a-z]+(?: [A-Z][a-z]+)?)\s+(?:said|says|wants|asked|prefers|insists|decided|agreed)\b/,
  /\bper\s+([A-Z][a-z]+|the [a-z]+ team)\b/,
  /\b(the [a-z]+ team)\s+(?:said|says|wants|asked|decided|agreed)\b/,
];

const NOT_NAMES = new Set(['I', 'We', 'You', 'They', 'He', 'She', 'It', 'Claude', 'Then', 'And', 'But', 'So', 'Also', 'Please', 'Everyone', 'Someone', 'Nobody']);

// Short-lived remarks get an automatic end condition instead of becoming
// permanent orders.
const SHORT_LIVED = [
  ['today', /\b(today|for today|this afternoon|this morning|tonight)\b/i, 'end of today'],
  ['for now', /\bfor now\b|\bfor the moment\b|\btemporar(y|ily)\b/i, 'until the person says otherwise — ask before relying on it later'],
  ['this PR', /\b(this|the current) (pr|pull request|branch)\b/i, 'until the current branch is merged'],
  ['until I say so', /\buntil (i say so|further notice|i tell you)\b/i, 'until the person lifts it'],
];

export function detectCues(prompt) {
  const text = String(prompt || '');
  const strong = STRONG.filter(([, re]) => re.test(text)).map(([n]) => n);
  const weak = WEAK.filter(([, re]) => re.test(text)).map(([n]) => n);
  let attribution = null;
  for (const re of ATTRIBUTION) {
    const m = text.match(re);
    if (m && !NOT_NAMES.has(m[1])) { attribution = m[1]; break; }
  }
  const shortLived = SHORT_LIVED.filter(([, re]) => re.test(text)).map(([n, , hint]) => ({ cue: n, hint }));
  // A question that only asks about something is not a decision.
  const isQuestionOnly = /\?\s*$/.test(text.trim()) && !strong.some((c) => !['always', 'never', 'until'].includes(c));
  return {
    strong,
    weak,
    attribution,
    shortLived,
    isDecision: !isQuestionOnly && (strong.length > 0 || weak.length >= 2),
    isStrong: !isQuestionOnly && strong.length > 0,
  };
}
