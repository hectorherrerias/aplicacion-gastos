// Elegir la categoría de un gasto a partir de su descripción (la tuya o el concepto del banco).
// Orden: 1) lo que tú corregiste antes para ese comercio, 2) lista de comercios y palabras,
// 3) parecido con tus gastos anteriores, 4) «Otros».
import { db } from './db';

export const CATEGORIAS = ['vivienda', 'alimentacion', 'transporte', 'ocio', 'salud', 'educacion', 'compras', 'suscripciones', 'cuidado', 'otros'];

export const plano = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const VACIAS = new Set(['con', 'para', 'por', 'del', 'los', 'las', 'una', 'uno', 'que', 'mas', 'muy']);
export const palabras = (s: string) => plano(s).split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 3 && !VACIAS.has(w));

// Palabras que pone el banco y no dicen nada del comercio
const RUIDO = new Set(['pago', 'pagos', 'movil', 'compra', 'compras', 'tarj', 'tarjeta', 'comision', 'recibo', 'concepto', 'cargo', 'adeudo', 'transaccion',
  'operacion', 'contactless', 'apple', 'pay', 'google', 'datafono', 'tpv', 'debito', 'credito', 'visa', 'mastercard', 'eur', 'euros', 'num', 'numero', 'ref',
  'referencia', 'fecha', 'bizum', 'enviado', 'recibido', 'transferencia', 'favor', 'esp', 'spain', 'espana', 'internet', 'web', 'online', 'www', 'com']);

/** Del concepto del banco se queda con el comercio: «PAGO MOVIL EN TROPICAL HOUSE, LEGANES ES, TARJ. :*663058» → «tropical house». */
export function comercio(descripcion: string): string {
  let t = plano(descripcion).replace(/\s+/g, ' ').trim();
  const conPrefijo = /^(pago movil en|pago en|pago con tarjeta( en)?|compra (tarj\.?|tarjeta|con tarjeta)?( en)?|compra en|compra|recibo|adeudo( de)?|cargo( de)?|transaccion)\b/.test(t);
  t = t.replace(/^(pago movil en|pago en|pago con tarjeta( en)?|compra (tarj\.?|tarjeta|con tarjeta)?( en)?|compra en|compra|recibo|adeudo( de)?|cargo( de)?|transaccion)\b\s*/, '');
  t = t.replace(/\b\d{4}x+\d{0,4}\b/g, ' ').replace(/tarj(eta)?\.?\s*:?\s*\*?\d+/g, ' ').replace(/comision\s*[\d.,]+/g, ' ').replace(/\*+\d+/g, ' ');
  // En los conceptos del banco, lo que va tras la primera coma suele ser la ciudad y el país
  if (conPrefijo && t.includes(',')) t = t.split(',')[0];
  t = t.replace(/concepto:.*$/, '').replace(/\b\d+([.,]\d+)?\b/g, ' ');
  return t.replace(/[^a-z0-9ñ&' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}
const clave = (descripcion: string) => palabras(comercio(descripcion)).filter((w) => !RUIDO.has(w)).slice(0, 4).join(' ');

// Comercios y palabras por categoría (el orden importa: lo más concreto primero)
const REGLAS: [RegExp, string][] = [
  [/netflix|spotify|spoty|hbo|disney ?\+?|prime video|amazon prime|apple\.com|icloud|itunes|youtube premium|ps ?plus|playstation plus|psn|game ?pass|xbox live|claude|anthropic|openai|chatgpt|midjourney|dazn|movistar ?plus|filmin|audible|kindle unlimited|google one|google storage|renting|suscripci|subscripci|patreon|twitch|canva|adobe|microsoft 365|office 365|nordvpn|tinder|bumble|duolingo|crunchyroll|deezer|tidal|github|notion|elevenlabs|perplexity|cursor|google play|google \*|patreon|onlyfans|ivoox|storytel/, 'suscripciones'],
  [/barber|peluquer|peinado|estetica|manicura|pedicura|depilaci|druni|primor|sephora|douglas|kiko|arenal|perfumer|cosmetic|crema|maquillaje|\bgel\b|champu|desodorante|colonia|perfume|spa\b|masaje/, 'cuidado'],
  [/farmacia|parafarmacia|dentist|dental|vitaldent|fisio|optica|multiopticas|gafas|lentillas|hospital|quiron|hm hospitales|sanitas|adeslas|dkv|asisa|medic|consulta|analisis|psicolog|clinica|podolog|nutricionista/, 'salud'],
  [/curso|libro|libreria|casa del libro|academia|matricula|universidad|uc3m|ucm|urjc|uam|tajamar|master|udemy|coursera|domestika|platzi|autoescuela|formacion|clases?\b|colegio|guarderia/, 'educacion'],
  [/gasolin|gasoil|diesel|carburante|repsol|cepsa|galp|\bbp\b|shell|petronor|ballenoil|plenoil|petroprix|esso|\bavia\b|estacion de servicio|e\.s\.|parking|aparcamiento|empark|telpark|\bsaba\b|peaje|autopista|via-?t|bip ?& ?drive|\bmetro\b|\bemt\b|crtm|consorcio|abono transporte|renfe|cercanias|ouigo|iryo|alsa|avanza|blablacar|autobus|\bbus\b|taxi|uber(?! ?eats)|cabify|\bbolt\b|free ?now|\bitv\b|taller|neumatic|norauto|midas|feu vert|lavado|ryanair|vueling|iberia|easyjet|air europa|\baena\b|vuelo|tren|gasolinera|recarga electrica|zity|share ?now|cooltra|acciona/, 'transporte'],
  [/mercadona|carrefour|lidl|\bdia\b|alcampo|aldi|eroski|hipercor|supercor|ahorramas|consum|bonpreu|condis|simply|caprabo|gadis|froiz|\bbm\b|supeco|primaprix|family cash|costco|makro|supermercado|\bsuper\b|hiper|glovo|just ?eat|uber ?eats|deliveroo|telepizza|domino|pizza|burger|burguer|mcdonald|\bkfc\b|\btgb\b|goiko|foster|vips|ginos|montaditos|rodilla|starbucks|tim hortons|granier|panader|pasteler|\bcafes?\b|cafeteria|\bbar\b|taberna|cervecer|restaurant|\brest\b|gastrobar|asador|sushi|kebab|churr|desayuno|comida|cena|almuerzo|aperitivo|merienda|tapas|fruter|carnicer|pescader|heladeria|bocadillo|wok|ramen|tacos|bodega|mesón|meson|kiosko|cerveza/, 'alimentacion'],
  [/amazon|amzn|aliexpress|temu|shein|kakobuy|cnfans|hoobuy|mulebuy|superbuy|pandabuy|allchinabuy|ebay|vinted|wallapop|vinted|\bzara\b(?! home)|pull ?& ?bear|pull and bear|bershka|stradivarius|massimo dutti|\bh ?& ?m\b|primark|mango|springfield|cortefiel|lefties|jack ?& ?jones|nike|adidas|decathlon|jd sports|foot ?locker|sprinter|snipes|uniqlo|asos|zalando|corte ingles|media ?markt|pccomponentes|apple store|\bfnac\b|worten|\bgame\b|bazar|regalo|ropa|jersey|camiseta|sudadera|pantalon|chaqueta|abrigo|vestido|zapatill|pilas|zapater|iphone|cargador|protector|funda|cable|auriculares|tecnologia|papeler|tiger|\bnormal\b|\baction\b|joyeria|reloj|floristeria|flores/, 'compras'],
  [/alquiler|hipoteca|comunidad|endesa|iberdrola|naturgy|holaluz|totalenergies|octopus|canal de isabel|factura (de )?(luz|agua|gas)|\bluz\b|gas natural|butano|movistar|vodafone|orange|\bdigi\b|\bo2\b|jazztel|pepephone|masmovil|lowi|simyo|yoigo|finetwork|fibra|ikea|leroy merlin|bricomart|brico ?depot|bauhaus|maisons du monde|jysk|conforama|zara home|mueble|santa lucia|seguro (de )?hogar|mapfre|linea directa|mutua|limpieza|lavanderia|ferreteria|electrodomestic/, 'vivienda'],
  [/cine|cines|yelmo|cinesa|kinepolis|ocine|concierto|entradas?|ticketmaster|eventbrite|fever|teatro|museo|steam|playstation|nintendo|epic games|xbox|minecraf|roblox|fortnite|riot|blizzard|instant gaming|eneba|g2a|tebex|\bgta|videojuego|juego|copas|discoteca|\bpub\b|shisha|cachimba|gimnasio|\bgym\b|basic ?fit|mcfit|altafit|holmes place|anytime fitness|padel|playtomic|futbol|partido|hotel|booking|airbnb|alojamiento|hostal|apartamento|escapada|viaje|loteria|apuestas|bet365|codere|bolera|karting|parque|zoo|escape room|festival|fiesta/, 'ocio'],
];

function porReglas(texto: string): string | null {
  const t = ` ${texto} `;
  const hit = REGLAS.find(([re]) => re.test(t));
  return hit ? hit[1] : null;
}

/** Recuerda la categoría que pusiste tú para ese comercio (al corregir al importar, al editar o al crear un gasto a mano). */
export function aprenderCategoria(userId: string, descripcion: string, categoria: string) {
  const k = clave(descripcion);
  if (!k || !CATEGORIAS.includes(categoria)) return;
  db.prepare(`INSERT INTO categoria_aprendida (user_id, clave, categoria, veces, updated_at) VALUES (?, ?, ?, 1, ?)
              ON CONFLICT(user_id, clave) DO UPDATE SET categoria = excluded.categoria, veces = veces + 1, updated_at = excluded.updated_at`)
    .run(userId, k, categoria, Date.now());
}

export function deducirCategoria(userId: string, descripcion: string): { categoria: string; como: string } {
  const k = clave(descripcion);
  // 1) Lo que tú elegiste antes para este comercio
  if (k) {
    const exacta = db.prepare('SELECT categoria FROM categoria_aprendida WHERE user_id = ? AND clave = ?').get(userId, k) as { categoria: string } | undefined;
    if (exacta) return { categoria: exacta.categoria, como: 'como lo pusiste tú antes' };
    const mias = new Set(k.split(' '));
    const aprendidas = db.prepare('SELECT clave, categoria FROM categoria_aprendida WHERE user_id = ? ORDER BY updated_at DESC LIMIT 2000').all(userId) as { clave: string; categoria: string }[];
    const parcial = aprendidas.find((a) => a.clave.split(' ').every((w) => mias.has(w)));
    if (parcial) return { categoria: parcial.categoria, como: `como «${parcial.clave}»` };
  }
  // 2) Comercios y palabras conocidos
  const regla = porReglas(comercio(descripcion)) || porReglas(plano(descripcion));
  if (regla) return { categoria: regla, como: '' };
  // 3) Parecido con tus gastos anteriores (solo palabras del comercio, sin las del banco)
  const mias = palabras(comercio(descripcion)).filter((w) => !RUIDO.has(w));
  if (mias.length) {
    const previos = db
      .prepare("SELECT description, category_id FROM expenses WHERE user_id = ? AND type = 'expense' AND category_id != 'otros' ORDER BY created_at DESC LIMIT 500")
      .all(userId) as { description: string; category_id: string }[];
    const puntos: Record<string, number> = {};
    const ejemplo: Record<string, string> = {};
    for (const p of previos) {
      const suyas = palabras(comercio(p.description)).filter((w) => !RUIDO.has(w));
      const n = mias.filter((w) => suyas.some((s) => s === w || (w.length >= 5 && s.length >= 5 && s.slice(0, 5) === w.slice(0, 5)))).length;
      if (n && CATEGORIAS.includes(p.category_id)) {
        puntos[p.category_id] = (puntos[p.category_id] || 0) + n;
        if (!ejemplo[p.category_id]) ejemplo[p.category_id] = p.description;
      }
    }
    const orden = Object.entries(puntos).sort((a, b) => b[1] - a[1]);
    if (orden.length && (orden.length === 1 || orden[0][1] > orden[1][1])) {
      return { categoria: orden[0][0], como: `como «${ejemplo[orden[0][0]]}»` };
    }
  }
  return { categoria: 'otros', como: '' };
}
