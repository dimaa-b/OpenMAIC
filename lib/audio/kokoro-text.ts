// Keep the original transcript intact. Normalize symbols for the English phonemizer only.
const symbols: Record<string, string> = {
  μ: 'mu',
  σ: 'sigma',
  Σ: 'sum',
  π: 'pi',
  χ: 'chi',
  α: 'alpha',
  β: 'beta',
  θ: 'theta',
  Δ: 'delta',
  '≤': 'less than or equal to',
  '≥': 'greater than or equal to',
  '≠': 'is not equal to',
  '≈': 'approximately',
  '±': 'plus or minus',
  '²': 'squared',
  '³': 'cubed',
  '√': 'square root of',
  '×': 'times',
  '÷': 'divided by',
  '−': 'minus',
  '∞': 'infinity',
  '→': 'goes to',
};
export function spokenChunks(input: string): string[] {
  const text = input
    .normalize('NFC')
    .replace(/p̂/gi, ' p hat ')
    .replace(/\\(?:frac|dfrac)\{([^{}]+)\}\{([^{}]+)\}/g, ' $1 over $2 ')
    .replace(/\\(?:bar|overline)\{([a-z])\}/gi, ' $1 bar ')
    .replace(/\\hat\{([a-z])\}/gi, ' $1 hat ')
    .replace(/\\(mu|sigma|theta|chi|beta|alpha|pi|delta)\b/gi, ' $1 ')
    .replace(/\\sqrt\b/g, ' square root of ')
    .replace(/\\pm\b/g, ' plus or minus ')
    .replace(/\\(?:times|cdot)\b/g, ' times ')
    .replace(/\\(?:left|right)\b/g, '')
    .replace(/\\[()[\]]|[{}]|\*\*/g, ' ')
    .replace(/([a-z])\u0304/gi, ' $1 bar ')
    .replace(/p\u0302/gi, ' p hat ')
    .replace(/[μσΣπχαβθΔ≤≥≠≈±²³√×÷−∞→]/g, (c) => ` ${symbols[c]} `)
    .replace(/\^2\b/g, ' squared ')
    .replace(/\^3\b/g, ' cubed ')
    .replace(/(\d)\s*%/g, '$1 percent ')
    .replace(/=/g, ' equals ')
    .replace(/(\d)\s*\/\s*(?=\d)/g, '$1 over ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  // Kokoro accepts at most 510 phonemes. Split at natural pauses, accounting for
  // very long numbers, and reassemble all parts into one timeline clip.
  const chunks: string[] = [];
  let rest = text;
  const maxLength = 140;
  while (rest.length > maxLength) {
    const sample = rest.slice(0, maxLength);
    const cut =
      [/[.!?]\s/g, /[,;:]\s/g, /\s/g]
        .map((re) => [...sample.matchAll(re)].at(-1)?.index ?? -1)
        .find((i) => i >= 50) ?? maxLength - 1;
    chunks.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
