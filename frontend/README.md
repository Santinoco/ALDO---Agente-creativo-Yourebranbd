# Observatorio del Agente Creativo

Frontend separado del backend para conversar con el agente y observar cada turno:
qué decidió el modelo, qué tools corrió y en qué orden, cuánto tardó cada paso,
cuántos tokens usó y cuánto costó (estimado).

No toca el backend: consume la misma API de FastAPI que la pantalla de demo.

## Cómo levantarlo

Requiere Node 20 o más nuevo.

1. La API, desde la raíz del repositorio:

   ```
   uvicorn yourebrand.api.app:app --port 8000
   ```

2. El front, desde `frontend/`:

   ```
   npm install
   npm run dev
   ```

   Abrir http://localhost:5173.

Si la API corre en otro puerto, se indica con `API_URL`:

```
$env:API_URL = "http://127.0.0.1:8001"; npm run dev
```

## Por qué un proxy y no CORS

El navegador bloquea pedidos de `localhost:5173` a `localhost:8000` porque son
orígenes distintos, y la API no habilita CORS. En vez de cambiar el backend,
Vite reenvía todo lo que empieza con `/api` a la API (`vite.config.ts`): para
el navegador hay un solo origen.

## Qué muestra

- **Conversación**: chat con el agente, ideas, la pausa de aprobación
  (aprobar, aprobar modificando campos o rechazar con un comentario), subida de
  videos y renders. Cada respuesta lleva las métricas de su turno; al hacer clic,
  el observatorio muestra ese turno.
- **Grafo del agente**: los nodos de LangGraph (`call_model`, `run_tools`,
  `await_approval`, `step_limit`) y una tarjeta por tool. Al llegar un turno se
  reproduce paso a paso, respetando el orden y los tiempos reales (comprimidos).
  Las tools que el modelo no eligió quedan apagadas.
- **Cascada del turno**: cada llamada a un modelo y cada tool en el tiempo del
  servidor; las llamadas que una tool hace por dentro van debajo de ella.
- **Eventos**: todo lo que emitió `core/trace.py`, en orden. Clic para ver el
  JSON completo.
- **Modelos y turnos**: costo, tokens, llamadas y latencia por modelo y por turno.

## Limitaciones conocidas

- **La traza llega al final del turno.** La API responde una sola vez con todos
  los eventos; mientras el agente trabaja solo se ve el tiempo transcurrido. Ver
  los pasos a medida que ocurren requiere streaming (SSE) en el backend.
- **El costo es una estimación**: tokens reales por la tabla de
  `src/lib/pricing.ts` (precios verificados el 1/12/2026). El plan gratuito de
  Gemini no cobra; el número es lo que costaría en el plan pago.
- **Las métricas de turnos anteriores viven en el navegador** (`localStorage`):
  la API no guarda la traza. Al retomar una conversación desde otro navegador,
  vuelven los mensajes pero no las métricas.
- Pensado para pantalla de escritorio.
