// Very small stop-word based language detector (FR-ART-30), used when a page
// does not declare its language. Good enough to tell common languages apart.

const STOPWORDS = {
  en: 'the and of to in is that it for was on are with as this be at by from have not but or an they which you were his her had their has been would there will can more',
  es: 'el la de que y en los se del las un por con una para es su al lo como más pero sus le ya o fue este ha sí porque esta son entre cuando muy sin sobre',
  fr: 'le la les de des et un une du en est que qui dans pour pas au sur ce il elle se plus par avec sont ont mais comme ou cette aux été être nous vous',
  de: 'der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach wird bei einer um am sind noch wie',
  it: 'il di che e la per un in non una sono del della le si con da al lo gli è ma come anche più nel alla dei delle questo ha essere stato loro',
  pt: 'o de que e do da em um para é com não uma os no se na por mais as dos como mas foi ao ele das tem à seu sua ou ser quando muito nos já está',
  nl: 'de het een van en in is dat op te zijn voor met die niet aan er maar om ook als bij of door nog wordt naar dan uit tot kan zich hij werd',
  sv: 'och i att det som en på är av för med till den har de inte om ett han men var jag sig från vi så kan när',
  pl: 'i w na z że się nie do to jest jak o po co ale tak za od czy przez dla jego już był może',
  ca: 'el la de i que a en els les per un una amb no és del al com més però els seu o va hi ha són',
};

const SETS = Object.fromEntries(Object.entries(STOPWORDS).map(([k, v]) => [k, new Set(v.split(' '))]));

export function detectLanguage(text) {
  const words = String(text || '')
    .toLowerCase()
    .split(/[^\p{L}']+/u)
    .filter(Boolean)
    .slice(0, 3000);
  if (words.length < 20) {
    // Scripts that identify the language on their own.
    if (/[぀-ヿ]/.test(text)) return 'ja';
    if (/[가-힯]/.test(text)) return 'ko';
    return null;
  }
  const sample = words.join(' ');
  if (/[぀-ヿ]/.test(sample)) return 'ja';
  if (/[가-힯]/.test(sample)) return 'ko';
  if (/[一-鿿]/.test(sample)) return 'zh';
  if (/[Ѐ-ӿ]/.test(sample)) return 'ru';
  if (/[؀-ۿ]/.test(sample)) return 'ar';
  if (/[Ͱ-Ͽ]/.test(sample)) return 'el';
  let best = null;
  let bestScore = 0;
  for (const [lang, set] of Object.entries(SETS)) {
    let score = 0;
    for (const w of words) if (set.has(w)) score++;
    if (score > bestScore) {
      best = lang;
      bestScore = score;
    }
  }
  return bestScore / words.length > 0.08 ? best : null;
}
