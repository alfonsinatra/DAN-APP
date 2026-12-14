// Precios del API de Anthropic (USD por millón de tokens), copiados de la página oficial:
// https://platform.claude.com/docs/en/about-claude/pricing (comprobado el 14-12-2026).
// Si Anthropic cambia los precios, se cambian AQUÍ y nada más.
export const PRECIOS = {
  "claude-sonnet-5-5": { entrada: 2, escritura_5m: 2.5, escritura_1h: 4, lectura_cache: 0.1, salida: 10 },
  // Haiku 5.5: hasta 100.000 tokens de entrada por llamada; por encima, la tarifa "larga"
  "claude-haiku-5-5": { entrada: 0.1, escritura_5m: 0.125, escritura_1h: 0.2, lectura_cache: 0.01, salida: 0.5,
    limite: 100_000, largo: { entrada: 0.5, escritura_5m: 0.625, escritura_1h: 1, lectura_cache: 0.05, salida: 2.5 } },
  "claude-opus-5-5": { entrada: 4, escritura_5m: 5, escritura_1h: 8, lectura_cache: 0.2, salida: 20 },
};
// Búsqueda web: 10 USD por cada 1.000 búsquedas (además de los tokens que traen los resultados)
export const BUSQUEDA_WEB_USD = 0.01;

// Precio de un modelo por su nombre (los alias con fecha o variantes caen en su familia)
export function precioModelo(model = "") {
  if (PRECIOS[model]) return PRECIOS[model];
  if (/haiku/.test(model)) return PRECIOS["claude-haiku-5-5"];
  if (/opus/.test(model)) return PRECIOS["claude-opus-5-5"];
  return PRECIOS["claude-sonnet-5-5"];
}
