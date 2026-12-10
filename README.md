# D.A.N. · DOTICS AND NANS

Asistente técnico con IA para los técnicos de DOTICS y NANS (puertas y barreras automáticas, FAAC/CLEMSA primero).
App instalable en el móvil (PWA) + servidor en Cloudflare Workers (plan gratis).

## Qué hace (versión 0.1)
- Acceso con código personal por técnico.
- Consultas por **voz** (dictado del navegador), **texto** o **foto** (cuadros, bornas, placas).
- Responde con Claude (Sonnet 5.5; Haiku 5.5 para saludos), busca en internet y muestra las fuentes. No inventa datos.
- DAN responde **hablando** con la voz de Microsoft Jorge en grave (Azure Speech). Si no hay clave de Azure, usa la voz del móvil.
- Núcleo animado: quieto en espera, gira al pensar, late con la voz al hablar. Tocar el núcleo calla a DAN.

## Estructura
- `src/index.js` → servidor (login, chat, voz).
- `src/prompt.js` → **cómo se comporta DAN** (editable).
- `public/` → la app (HTML, estilos, animación, iconos).
- `wrangler.toml` → configuración de Cloudflare (voz, tono, modelos).

## Secretos (en Cloudflare → tu Worker → Settings → Variables and Secrets)
| Nombre | Qué es |
|---|---|
| `ANTHROPIC_API_KEY` | Clave del API de Anthropic |
| `TECNICOS` | Técnicos y códigos: `Alfonso:1234, Mireya:5678, Julián:...` |
| `AZURE_SPEECH_KEY` | Clave de Azure Speech (voz de DAN) |

Para **añadir o quitar un técnico** solo hay que editar `TECNICOS`. Al cambiarlo, todos tienen que volver a meter su código.

## Próximas fases
1. Presupuestos: preguntar DOTICS/NANS, generar PDF con el formato de Stelorder y enviarlo por correo a revisión (nunca al cliente).
2. Convertir presupuestos de subcontrata (mismas partidas + margen por partida; cálculos en código).
3. Integración con Stelorder API.

## Probar en local
```
npm install
cp .dev.vars.example .dev.vars   # y rellena las claves
npm run dev
```
