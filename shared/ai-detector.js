// Heuristic "is this AI-written?" scorer.
//
// This is NOT a trained classifier — there's no model shipped in the
// extension. It scores text against linguistic patterns that are well
// documented as common in LLM output (see Wikipedia:Signs of AI writing,
// maintained by WikiProject AI Cleanup) plus a couple of classic
// stylometric signals (sentence-length "burstiness"). It is a best-effort
// estimate, and both false positives (careful human writers who also avoid
// contractions and hedge precisely) and false negatives (AI text edited by
// a human) are expected. Every consumer of `score` should present it as an
// estimate, never as proof.
(function (root) {
  "use strict";

  // Each phrase/word list is matched case-insensitively with word boundaries.
  // `weight` is the per-match evidence strength; categories with longer,
  // more distinctive phrases get higher weight than single common words.
  const CATEGORIES = [
    {
      label: "Stock AI vocabulary",
      weight: 1,
      cap: 6,
      patterns: [
        /\bdelve(?:s|d|ing)?\b/gi,
        /\bunderscore(?:s|d)?\b/gi,
        /\btestament\b/gi,
        /\btapestry\b/gi,
        /\bintricaci(?:es|y)\b/gi,
        /\bintricate\b/gi,
        /\bmultifaceted\b/gi,
        /\bmyriad\b/gi,
        /\bplethora\b/gi,
        /\bholistic\b/gi,
        /\bsynerg(?:y|ies|istic)\b/gi,
        /\bleverag(?:e|ing|ed)\b/gi,
        /\bparadigm\b/gi,
        /\bcutting-edge\b/gi,
        /\bgame-changer\b/gi,
        /\bgroundbreaking\b/gi,
        /\bfoster(?:s|ing|ed)?\b/gi,
        /\bgarner(?:s|ing|ed)?\b/gi,
        /\bbolster(?:s|ing|ed)?\b/gi,
        /\bencompass(?:es|ing|ed)?\b/gi,
        /\brobust\b/gi,
        /\bseamless(?:ly)?\b/gi,
        /\brealm\b/gi,
        /\belevate(?:s|d)?\b/gi,
        /\bpivotal\b/gi,
        /\bvibrant\b/gi,
        /\bcrucial\b/gi,
        /\binvaluable\b/gi,
        /\bvaluable\b/gi,
        /\bunlock(?:s|ing|ed)?\s+the\b/gi,
        /\bnestled\b/gi,
        /\bboasts?\b/gi,
      ],
    },
    {
      label: "Significance / legacy inflation",
      weight: 2,
      cap: 4,
      patterns: [
        /\bstands? as (?:a|an)\b/gi,
        /\bserves? as (?:a|an)\b/gi,
        /\bis a testament to\b/gi,
        /\bplays? a (?:pivotal|vital|crucial|significant|key) role\b/gi,
        /\bmarking a (?:pivotal|significant|key|new) (?:moment|chapter|era)\b/gi,
        /\breflects? (?:a |the )?broader\b/gi,
        /\bsymboliz(?:es|ing) its\b/gi,
        /\bcontributing to the\b/gi,
        /\bsetting the stage for\b/gi,
        /\brepresents? a (?:shift|turning point)\b/gi,
        /\bevolving landscape\b/gi,
        /\bindelible mark\b/gi,
        /\bdeeply rooted\b/gi,
      ],
    },
    {
      label: "Promotional / brochure language",
      weight: 2,
      cap: 4,
      patterns: [
        /\bin the heart of\b/gi,
        /\bmust-visit\b/gi,
        /\bbreathtaking\b/gi,
        /\brenowned\b/gi,
        /\brich (?:cultural )?heritage\b/gi,
        /\bnatural beauty\b/gi,
        /\bcommitment to excellence\b/gi,
        /\bexemplifies\b/gi,
        /\bshowcas(?:es|ing|ed)\b/gi,
      ],
    },
    {
      label: "Vague attribution / weasel words",
      weight: 2,
      cap: 4,
      patterns: [
        /\bexperts (?:say|argue|believe|note)\b/gi,
        /\bindustry reports? (?:suggest|show|indicate)\b/gi,
        /\bobservers have (?:noted|cited)\b/gi,
        /\bsome critics argue\b/gi,
        /\bmany believe\b/gi,
        /\bstudies (?:show|suggest)\b(?!\s+that\s+\d)/gi,
      ],
    },
    {
      label: "Superficial -ing tacked-on clause",
      weight: 2.5,
      cap: 4,
      patterns: [
        /,\s*(?:highlighting|underscoring|emphasizing|reflecting|symbolizing|showcasing|ensuring|fostering|cultivating|contributing to|solidifying|reinforcing)\b[^.!?]{0,80}[.!?]/gi,
      ],
    },
    {
      label: "Copula avoidance",
      weight: 1.5,
      cap: 5,
      patterns: [
        /\b(?:serves?|stands?|functions?) as (?:a|an|the)\b/gi,
        /\b(?:boasts?|features?|offers?) (?:a|an)\b/gi,
      ],
    },
    {
      label: "Negative parallelism",
      weight: 3,
      cap: 3,
      patterns: [
        /\bnot only\b[^.!?]{0,80}\bbut\b/gi,
        /\bit'?s not (?:just|merely)\b[^.!?]{0,60}\bit'?s\b/gi,
        /\bisn'?t (?:just|merely)\b[^.!?]{0,60}\bit'?s\b/gi,
      ],
    },
    {
      label: "Rule-of-three list",
      weight: 1.5,
      cap: 4,
      patterns: [
        /\b\w+, \w+,? and \w+\b/g,
      ],
    },
    {
      label: "False range ('from X to Y')",
      weight: 2,
      cap: 3,
      patterns: [/\bfrom\b[^.!?,]{2,40}\bto\b[^.!?,]{2,40},?\s*from\b[^.!?,]{2,40}\bto\b/gi],
    },
    {
      label: "Filler phrases",
      weight: 1.5,
      cap: 5,
      patterns: [
        /\bin order to\b/gi,
        /\bdue to the fact that\b/gi,
        /\bat this point in time\b/gi,
        /\bin the event that\b/gi,
        /\bit is important to note that\b/gi,
        /\bit should be noted that\b/gi,
        /\bit'?s worth noting that\b/gi,
        /\bneedless to say\b/gi,
      ],
    },
    {
      label: "Excessive hedging",
      weight: 2,
      cap: 3,
      patterns: [
        /\bcould potentially\b/gi,
        /\bmight possibly\b/gi,
        /\bit could be argued that\b/gi,
        /\bit is possible that\b[^.!?]{0,60}\bmight\b/gi,
      ],
    },
    {
      label: "Persuasive-authority tropes",
      weight: 1.5,
      cap: 4,
      patterns: [
        /\bat its core\b/gi,
        /\bthe real question is\b/gi,
        /\bwhat really matters\b/gi,
        /\bthe heart of the matter\b/gi,
        /\bin reality\b/gi,
      ],
    },
    {
      label: "Signposting / tutorial voice",
      weight: 2,
      cap: 3,
      patterns: [
        /\blet'?s dive (?:in|into)\b/gi,
        /\blet'?s explore\b/gi,
        /\blet'?s break (?:this|it) down\b/gi,
        /\bhere'?s what you need to know\b/gi,
        /\bwithout further ado\b/gi,
      ],
    },
    {
      label: "Chatbot / assistant leakage",
      weight: 4,
      cap: 3,
      patterns: [
        /\bas an ai(?: language model)?\b/gi,
        /\bi don'?t have (?:personal|real-time) (?:opinions|access|information)\b/gi,
        /\bup to my (?:last training update|knowledge cutoff)\b/gi,
        /\bi hope this helps\b/gi,
        /\bfeel free to\b/gi,
        /\blet me know if\b/gi,
        /\bcertainly!\s/gi,
        /\byou'?re absolutely right\b/gi,
        /\bgreat question\b/gi,
        /\bas of my last update\b/gi,
      ],
    },
    {
      label: "Knowledge-cutoff hedge",
      weight: 2.5,
      cap: 3,
      patterns: [
        /\bwhile specific details (?:are|remain) (?:limited|scarce)\b/gi,
        /\bbased on available information\b/gi,
      ],
    },
    {
      label: "Generic upbeat conclusion",
      weight: 2,
      cap: 3,
      patterns: [
        /\bthe future looks bright\b/gi,
        /\bexciting times (?:lie )?ahead\b/gi,
        /\bin the ever-evolving world of\b/gi,
        /\bcontinues to evolve\b/gi,
        /\bin today'?s (?:fast-paced|digital|ever-changing) (?:world|age|landscape)\b/gi,
      ],
    },
    {
      label: "Overused transition connectors",
      weight: 0.6,
      cap: 6,
      patterns: [
        /\bmoreover\b/gi,
        /\bfurthermore\b/gi,
        /\badditionally\b/gi,
        /^\s*overall,/gim,
        /\bin conclusion\b/gi,
        /\bto sum up\b/gi,
        /\bin summary\b/gi,
      ],
    },
    {
      label: "Consistent hyphenated compounds",
      weight: 0.6,
      cap: 5,
      patterns: [
        /\bthird-party\b/gi,
        /\bcross-functional\b/gi,
        /\bclient-facing\b/gi,
        /\bdata-driven\b/gi,
        /\bdecision-making\b/gi,
        /\breal-time\b/gi,
        /\blong-term\b/gi,
        /\bend-to-end\b/gi,
      ],
    },
    {
      label: "Curly quotes (chatbot default typography)",
      weight: 0.8,
      cap: 4,
      patterns: [/[“”]/g],
    },
    {
      label: "Em dash overuse",
      weight: 0.7,
      cap: 6,
      patterns: [/—/g],
    },
  ];

  function countMatches(text, regex) {
    const matches = text.match(regex);
    return matches ? matches.length : 0;
  }

  function splitSentences(text) {
    return text
      .replace(/\s+/g, " ")
      .trim()
      .split(/(?<=[.!?])\s+(?=[A-Z0-9"'“])/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function wordCount(text) {
    const m = text.match(/[A-Za-z0-9'’-]+/g);
    return m ? m.length : 0;
  }

  // Coefficient of variation of sentence lengths (in words). Lower = more
  // uniform sentence lengths, which correlates with LLM output; human
  // writing tends to mix short and long sentences ("burstiness").
  function burstinessContribution(sentences) {
    // Sentence-length variance is noisy on tiny samples, so require a
    // minimum and scale confidence up gradually with sample size. This is
    // a vocabulary-independent signal (unlike the phrase-bank categories
    // above), so it matters most on well-written AI text that doesn't lean
    // on stock phrasing.
    if (sentences.length < 3) return { contribution: 0, cov: null };
    const lens = sentences.map(wordCount).filter((n) => n > 0);
    if (lens.length < 3) return { contribution: 0, cov: null };
    const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
    if (mean === 0) return { contribution: 0, cov: null };
    const variance = lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length;
    const stdev = Math.sqrt(variance);
    const cov = stdev / mean;
    const confidence = Math.min(1, (lens.length - 3) / 8 + 0.4);
    // Human prose commonly sits ~0.5+ CoV; below ~0.3 reads as unusually
    // uniform. Scale linearly between 0.55 (no contribution) and 0.15 (max).
    const contribution = Math.max(0, Math.min(1, (0.55 - cov) / 0.4)) * 2.2 * confidence;
    return { contribution, cov };
  }

  /**
   * Analyze a block of text and return a heuristic AI-likelihood score.
   * @param {string} text
   * @returns {{score:number, words:number, sentences:number, reasons:Array<{label:string,count:number}>, cov:number|null}}
   */
  function analyzeText(text) {
    const clean = (text || "").trim();
    const words = wordCount(clean);
    const sentences = splitSentences(clean);

    if (words < 6) {
      return { score: 0, words, sentences: sentences.length, reasons: [], cov: null };
    }

    let raw = 0;
    const reasons = [];

    for (const category of CATEGORIES) {
      let count = 0;
      for (const pattern of category.patterns) {
        count += countMatches(clean, pattern);
      }
      if (count === 0) continue;
      const capped = Math.min(count, category.cap);
      // Density-normalize per ~120 words so long vs. short blocks are
      // comparable, then apply the category weight.
      const density = capped / Math.max(1, words / 120);
      raw += density * category.weight;
      reasons.push({ label: category.label, count });
    }

    const burst = burstinessContribution(sentences);
    raw += burst.contribution;

    // Saturating curve: diminishing returns as evidence piles up, output
    // bounded to [0, 1).
    const score = 1 - Math.exp(-raw / 3.2);

    reasons.sort((a, b) => b.count - a.count);

    return {
      score: Math.max(0, Math.min(1, score)),
      words,
      sentences: sentences.length,
      reasons: reasons.slice(0, 4),
      cov: burst.cov,
    };
  }

  /**
   * Analyze many text blocks at once. Returns the same shape as
   * analyzeText per item, in the same order.
   */
  function analyzeBlocks(texts) {
    return texts.map(analyzeText);
  }

  root.AIDetectorEngine = { analyzeText, analyzeBlocks };
})(typeof self !== "undefined" ? self : this);
