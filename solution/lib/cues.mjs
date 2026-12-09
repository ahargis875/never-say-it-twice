// Deterministic detection of decisions said in passing. A message is a
// candidate rule when it carries a lasting signal (it generalises beyond
// the current task: "in this repo", "from now on", "every", "our style",
// "X must…", "use X, not Y") and no task-local signal outweighs it ("yet",
// "for this file", "just explain", "never mind", "see if"). The remember
// skill makes the final call; this only decides when to ask.

const STRONG = [
  // Explicitly lasting.
  ['from now on', /\b(from now on|going forward|from here on|in (the )?future|moving forward|henceforth|starting (now|today)|applies to (all|every|any)|this applies to|all future|(and )?every(thing|one)? (after|from) (it|this|here)|for (the rest of|all) (the |this )?(sprint|week|project|release|quarter))\b/i],
  ['we agreed', /\bwe(?:'ve| have)? (agreed|decided|settled|standardi[sz]ed)\b/i],
  ['the team decided', /\b(team|we|they|[A-Z][a-z]+) (decided|agreed)\b/],
  ['in this repo', /\b(in|for|across) (this|the|our) (repo|repository|project|codebase|code ?base|app|monorepo|service|org)\b|\bfor this codebase\b|\bhere,? we\b|\bin here\b|\bcode here\b|\bwrite here\b/i],
  ['our convention', /\b(the rule is|rule of thumb|our (convention|policy|standard|style|guidelines?|contract|process|stack)|[a-z]+ style:|house style|arch(itecture)? guidelines?|coding standards?|style guide|(team|project|repo|our|house|naming) conventions?|conventions?:|that'?s the (convention|rule|standard|norm)|what we standardi[sz]e on|our [\w-]+ (voice|tone|style) is)\b/i],
  ['every time', /\b(every ?time|each time|for everything|in every|everywhere|every (pr|file|commit|handler|endpoint|function|func|migration|change|test|release|component)|for every [\w-]+|in everything|in all (code|files|new|our|of))\b/i],
  ['remember', /\bremember (that|to)\b|\bkeep (that|this) in mind\b|\bkeep in mind\b|\bnote that\b|\bfor the record\b|\bheads up\b|\bfyi\b|\bjust so you know\b|\bfor (context|your info(rmation)?)\b/i],
  ['always / never', /\b(always|never)\b/i],
  ['until', /\b(until|till|through|during|while)\b.{0,60}\b(lands?|merged?|ships?|done|finish(es|ed)?|over|runs?|running|freeze|migration|release|end|friday|monday|tuesday|wednesday|thursday|week|month|quarter|sprint|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\b/i],
  ['this sprint', /\b(this|next) (sprint|week|month|quarter|release cycle)\b|\bfeature.?frozen\b|\b(code|feature) freeze\b/i],
  ['leave … alone', /\b(leave|keep)\b.{1,60}\balone\b/i],
  // Prescriptive shape.
  ['use X, not Y', /\b(use|run|prefer|pick|go with|stick (to|with))\s+`?[\w@./:+-]+`?(\s+\w+){0,3}\s*(,|—|–|-|;)?\s*(not|instead of|rather than|over)\s+`?[\w@./:+-]+/i],
  ['X, not Y', /`?[\w@./:+-]{2,}`?\s*,\s*not\s+`?[\w@./:+-]{2,}`?(\s|[.!]|$)/i],
  ['instead of', /\binstead of\b|\brather than\b/i],
  ['we use', /\bwe (don'?t|do not) (support|use|allow|do)\b|(?<!\b(should|can|could|do|shall|would|will|did|must)\s)\bwe(?:'re| are)? (use|using|pin|write|keep|run|deploy|target|on|follow|wrap|store|manage|do|squash|squash-merge|rebase|vendor|ship|release|tag|version|host|build|lint|format|review|name|prefix|log|route|serve|avoid|dropped|own|only|go with|standardi[sz]e on|standardi[sz]ing on|moved to|switched to)\b|\bwe'?re on\b|\bour\s+[\w-]+\s+(is|are|uses?|runs?)\b/i],
  ['must / required', /\b(must|mustn'?t|must not|shall|are mandatory|is mandatory|is required|are required|requires?|need(s)? to (be|stay|follow)|has to be|have to be)\b/i],
  ['should (generic)', /\b(all|every|each|any|new|our|public|exported)\s+[\w-]+(\s+[\w-]+)?\s+(should|must|need to|needs to|have to|has to|go(es)?|live|use)\b|\b[\w-]+s (should|need to) (follow|stay|be|use|go)\b/i],
  ['no new X', /\bno (new|more|full)\s+`?[\w-]+|\bwithout asking( me)?\b|\bnot? [\w-]+ anymore\b|\bno [\w-]+ (without|unless)\b/i],
  ['only way', /\b(is|are) the only (way|place|thing)\b|\bonly (via|through|with|in|under)\b|\bexclusively\b|\b[\w-]+ only,/i],
  ["don't touch", /\b(don'?t|do not|dont|never)\s+(ever\s+)?(touch|edit|modify|change|use|run|commit|push|call|import|add|mock|create|bump|write|tag|mix|merge|deploy|log|print|store|expose|send|delete|drop|disable|introduce|reintroduce|hand-edit|reach for|bypass|skip)\b/i],
  ['X said', /\b([A-Z][a-z]+|the [a-z]+ team|the (tech lead|lead|cto|pm|manager|architect|dba|boss|client|customer))\s+(said|says|wants|asked|prefers|insists|requires|mentioned)\b|\basked me to (pass (it |this |that )?(along|on)|tell you|let you know|relay)\b/],
  ['per X', /\bper\s+([A-Z][a-z]+|the [a-z]+ team)\b/i],
  ['I prefer', /\b(i|we) (prefer|like)\b.{0,40}\b(over|to|instead|rather)\b|\bi prefer\b|\bi'?d rather\b|\bi'?d like\b.{0,100}\b(everything|everywhere|always|all|every)\b|\bstick with (that|this|it)\b/i],
  ['let us go with', /\blet'?s (go with|use|stick|standardi[sz]e|switch|move)\b/i],
  ['for now', /\bfor now\b|\buntil (further notice|i say so)\b|\btemporar(y|ily)\b/i],
  ['actually', /\bactually,?\s+(use|it'?s|we|make|let'?s|port|the)\b|\b(update|correction|change of plan):/i],
  ['no X / stop X', /(^|[.!;]\s+)(no|stop)\s+(more\s+)?[a-z-]+(ing|s)?\b/i],
  // Plain statements of how the project works.
  ['we are an X shop', /\bwe'?re an? [\w.+#-]+ (shop|house|team|org|company)\b|\bwe are an? [\w.+#-]+ (shop|house|team|org|company)\b/i],
  ['all X are done Y', /\b(all|every|each) (of )?(our |the )?[\w-]+( [\w-]+)? (are|is|get|gets|go|goes) (stored|kept|written|named|formatted|wrapped|logged|deployed|versioned|validated|documented|prefixed|tagged|pinned|served|handled|managed|generated|reviewed|squashed|squash-merged|merged|encrypted|cached|hosted|built|signed|routed|sent|passed|returned|declared|defined|placed|put|imported|exported|translated|localized|measured|expressed|rounded)\b/i],
  ['source of truth', /\b(is|are) the (single )?source of truth\b|\b(is|are) (frozen|deprecated|read-only|off-limits)\b|\b(nobody|no one|no-one) (is allowed|may|should|can|gets to)\b|\b(is|are)n'?t allowed\b|\b(is|are) not allowed\b/i],
  ['follows the pattern', /\b(follow|follows) (the|this|our|a) (pattern|format|naming|scheme|convention|layout)\b|\b(are|is) named (like|after|with|as)\b/i],
  ['lives in', /\b(lives?|are kept|is kept|are stored|is stored|are defined|is defined|are configured|is configured) (in|under|inside|at)\s+`?[\w@./-]+/i],
  ['goes through', /\b(go|goes|must go|should go|has to go|have to go) through\b/i],
  ['X only', /\b[\w]+-only\b|\b(in|on|from|via) (ci|main|prod|staging|the ci|the pipeline)( pipeline)? only\b|\bonly [\w-]+( [\w-]+)? (go|goes|get|gets|are allowed|is allowed|land|lands)\b/i],
  ['done with X', /\b(are|is|get|gets) (written|built|generated|wrapped|prefixed|redeployed|deployed|managed|hosted|injected|validated|run|released|published|tagged|versioned|formatted|linted) (with|from|by|on|in|as|via|through|at|before|using)\b/i],
  ['keep new X as', /\bkeep (all |new |every |our )[\w-]+( [\w-]+)? (as|in|under|on|to)\b/i],
  ['keep consistent', /\bkeep (it|them|new [\w ]+)? ?consistent\b|\bstay consistent\b/i],
  // Other languages (a few strong markers each).
  ['de', /(ab sofort|in diesem (projekt|repo)|ausschließlich|bitte keine|\bimmer\b|niemals|nie wieder|grundsätzlich|in allen|alle neuen|müssen|bei uns)/i],
  ['es', /(a partir de ahora|de ahora en adelante|\bsiempre\b|\bnunca\b|no toquen|no toques|hasta que|en este (repo|proyecto)|todos los|todas las|tienen que|tiene que|hay que|deben)/i],
  ['fr', /(à partir de maintenant|désormais|\btoujours\b|\bjamais\b|pour ce dépôt|dans ce projet|on utilise)/i],
  ['ru', /(у нас (в |принято|все|всё)|запомни|всегда|никогда|только через|в этом (проекте|репозитории)|мы пишем|мы используем|не выполняем|не используй|с этого момента)/i],
  ['zh', /(我们项目|所有|必须|不要|总是|永远不|以后|一律)/],
  ['ja', /(ルール|必ず|すべて|常に|しないで|禁止|今後)/],
  ['tr', /(\bbizde\b|projemizde|ekibimizde|her zaman|asla|kullanıyoruz|kullanmıyoruz)/i],
  ['ko', /(우리 팀은|우리 프로젝트|우리는|항상|절대|하기로 했)/],
  ['pl', /(\bu nas\b|w naszym (projekcie|repo)|zawsze|nigdy|używamy)/i],
  ['it', /(nel nostro (progetto|repo)|\bda noi\b|\bsempre\b|\bmai\b|usiamo|non usiamo)/i],
  ['pt', /(no nosso (projeto|repo)|\busamos\b|\bsempre\b|\bnunca\b|a gente usa)/i],
  ['uz', /(bu loyihada|har doim|hech qachon|ishlatmang|tegmang|\bfaqat\b|kelajakda|bundan buyon|\bdoim\b)/i],
];

const WEAK = [
  ["don't", /\b(don'?t|do not|dont)\b/i],
  ["let's", /\blet'?s\b/i],
  ['because', /\bbecause\b|\bsince (the|our|we)\b|\bso that\b|\bdepends on it\b|\bexpects? it\b/i],
  ['should', /\b(we|you) (should|must|need to)\b/i],
  ['please', /\b(pls|please)\s+(use|keep|write|put|go)\b/i],
  ['for X use Y', /\b(for|across) (all|any|anything|every|new)\b/i],
  ['X uses Y', /^\s*[\w-]+(\s[\w-]+)?:?\s+(use|uses|hit|go|goes|live|lives|run|runs)\s/i],
];

// Signals that the instruction is about the current task only.
const LOCAL = [
  /\b(yet|(?<!ask(ing)? (me |us )?)first|right now|at the moment|for this (one|file|test|run|change|function|call|commit|refactor|task|ticket|bug))\b/i,
  /\bthis (one )?(test run|change|refactor|diff|function|file|commit)\b/i,
  /\bjust (explain|tell|show|describe|look|check|answer|generate|get it|do it|summari[sz]e)\b/i,
  /\b(never ?mind|don'?t worry|no worries|wait,? no|carry on|it'?s fine)\b/i,
  /\b(try|see if|could you|can you|would you|any idea|what does|how do)\b/i,
  /\b(hold off|after this|once (you|i)|then switch back|switch back)\b/i,
  /(solo dime|nur erklären|просто объясни|faqat tushuntir|explique seulement)/i,
  /\bnever seen\b/i,
  /\b(out of scope|in a hurry|just curious|is there a reason|wrong (file|one|path|name|branch|link)|i gave you|would have been|but whatever)\b/i,
  /^\s*(only|just) (change|rename|edit|touch|update|fix|modify|run|do|look at)\b|\bjust the\b|\bnot the whole\b/i,
  /\balways (fun|nice|great|annoying|weird|funny|a pain|lovely)\b/i,
  // "Run the tests. Do not change any files." limits this request only.
  /\b(don'?t|do not) (change|modify|edit|touch|write|run|execute|install|commit|push|delete) (any ?thing|any files?|any code|the code|any commands?|it)\s*(yet|now)?\s*([.!]|$)/i,
];

const ATTRIBUTION = [
  /\b([A-Z][a-z]+(?: [A-Z][a-z]+)?)\s+(?:said|says|wants|asked|prefers|insists|decided|agreed|requires|mentioned)\b/,
  /\b[Pp]er\s+(the [a-z]+ team|[A-Z][a-z]+)\b/,
  /\b(the [a-z]+ team)\s+(?:said|says|wants|asked|decided|agreed|requires)\b/i,
];

const NOT_NAMES = new Set(['I', 'We', 'You', 'They', 'He', 'She', 'It', 'Claude', 'Then', 'And', 'But', 'So', 'Also', 'Please', 'Everyone', 'Someone', 'Nobody', 'This', 'That']);

// Short-lived remarks get an automatic end condition instead of becoming
// permanent orders.
const SHORT_LIVED = [
  ['today', /\b(today|for today|this afternoon|this morning|tonight)\b/i, 'end of today'],
  ['for now', /\bfor now\b|\bfor the moment\b|\btemporar(y|ily)\b/i, 'until the person says otherwise — ask before relying on it later'],
  ['this PR', /\b(this|the current) (pr|pull request|branch)\b/i, 'until the current branch is merged'],
  ['until I say so', /\buntil (i say so|further notice|i tell you)\b/i, 'until the person lifts it'],
  ['this sprint', /\b(this|next) (sprint|week|month|quarter)\b/i, 'until the end of that period: give a date'],
  ['until X', /\b(until|till|through|during|while)\b.{0,60}\b(lands?|merged?|ships?|done|finish(es|ed)?|over|runs?|running|freeze|migration|release)\b/i, 'until that happens: use a branch, tag or date condition'],
];

// Cues that by themselves say a lasting rule; the rest need support.
const LASTING = new Set(['source of truth', 'follows the pattern', 'we are an X shop', 'all X are done Y', 'tr', 'ko', 'pl', 'it', 'pt', 'zh', 'ja', 'from now on', 'we agreed', 'the team decided', 'in this repo', 'our convention', 'every time', 'remember', 'this sprint', 'use X, not Y', 'X, not Y', 'we use', 'only way', 'no new X', 'per X', 'X said', 'let us go with', 'keep consistent', 'I prefer', 'leave … alone', 'de', 'es', 'fr', 'ru', 'uz']);

export function detectCues(prompt) {
  const text = String(prompt || '');
  const strong = STRONG.filter(([, re]) => re.test(text)).map(([n]) => n);
  const weak = WEAK.filter(([, re]) => re.test(text)).map(([n]) => n);
  const local = LOCAL.filter((re) => re.test(text)).length;
  let attribution = null;
  for (const re of ATTRIBUTION) {
    const m = text.match(re);
    if (m && !NOT_NAMES.has(m[1])) { attribution = m[1]; break; }
  }
  const shortLived = SHORT_LIVED.filter(([, re]) => re.test(text)).map(([n, , hint]) => ({ cue: n, hint }));
  const lasting = strong.filter((c) => LASTING.has(c)).length;
  // Score: lasting cues count double, other strong cues once, weak cues
  // half; task-local signals subtract.
  // Explicit markers ("going forward", "remember") survive a task request
  // around them: rules are often buried in one.
  const explicit = strong.some((c) => ['from now on', 'remember', 'we agreed', 'the team decided', 'our convention'].includes(c));
  const score = lasting * 2 + (strong.length - lasting) + weak.length * 0.5 - (explicit ? 0 : local * 2.5);
  // A question that only asks about something is not a decision.
  // A question with a note on how to answer ("What runs the tests? Answer in
  // one line") is still a question.
  const isQuestionOnly = lasting === 0 && (/\?\s*$/.test(text.trim()) || (/^\s*(what|which|how|where|why|when|who|can|could|is|are|does|do|should)\b[^?]{0,200}\?/i.test(text) && !explicit));
  const isDecision = !isQuestionOnly && score >= 1 && (strong.length > 0 || weak.length >= 2);
  return {
    strong,
    weak,
    attribution,
    shortLived,
    isDecision,
    isStrong: isDecision && (lasting > 0 || score >= 2),
  };
}
