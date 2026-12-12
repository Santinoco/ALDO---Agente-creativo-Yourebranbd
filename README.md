# ALDO: Agente Creativo de Yourebrand

ALDO es un agente de IA que ayuda al equipo de una agencia de marketing digital a pensar, ajustar y guardar ideas de contenido para cada cliente, respetando la línea de la marca, sin repetir lo ya publicado y siempre con aprobación humana antes de escribir en un sistema externo.

Trabajo Final Integrador de la certificación **AI Agent Developer (ITBA)**. Arquitectura elegida: **agente único robusto** (opción A de la consigna).

---

## Integrantes

- Santino Tripodi

---

## Problema

Yourebrand gestiona el contenido de muchos clientes a la vez. Para cada uno, el equipo tiene que:

- proponer ideas de contenido (UGC y diseño) que respeten el tono, los pilares y el público de **esa** marca;
- no repetir lo que el cliente ya publicó ni lo que el equipo ya guardó;
- iterar las ideas con comentarios y llevar las elegidas a la base del equipo en Notion;
- editar los videos UGC crudos que graban los clientes, una tarea repetitiva y lenta.

Hoy eso depende de la memoria y el tiempo de cada persona. Con varios clientes en paralelo, las ideas se repiten, se mezclan estilos entre marcas y lo que se decide en una charla no siempre llega a Notion.

---

## Usuario

Los **empleados de la agencia**: creativos, community managers y editores. Lo usan en el momento de planificar contenido para un cliente:

1. eligen el cliente con el que trabajan;
2. conversan con el agente para pedir y ajustar ideas;
3. aprueban qué se guarda en Notion;
4. suben un video crudo y aprueban el plan de edición antes de renderizar.

No necesitan saber programar: todo se hace desde el navegador.

---

## Descripción

ALDO es un agente conversacional con tools. En cada turno **el modelo decide** qué hacer según el pedido; no hay una secuencia fija.

Lo que puede hacer:

- **Pedir aclaraciones** cuando al pedido le falta algo para generar (por ejemplo, si es UGC o diseño), en vez de suponer.
- **Consultar la marca y sus posts anteriores** (`get_brand_info`, `get_previous_posts`).
- **Generar ideas** UGC o de diseño aplicando la skill del tipo pedido (`generate_ideas`).
- **Refinar una idea** con un comentario de la persona (`refine_idea`).
- **Detectar repeticiones por su cuenta**: compara ideas contra lo publicado y lo ya guardado en Notion, y dice cuál se parece, a qué y por qué (`check_similarity`).
- **Cargar el criterio de una skill** cuando lo necesita (`load_skill`).
- **Guardar en Notion** las ideas elegidas, **solo después de que la persona apruebe, modifique o rechace** (`save_ideas_to_notion`).
- **Editar videos UGC**: arma un plan de edición con Claude Opus (`plan_video_edit`), se pausa para que la persona lo apruebe y recién entonces renderiza con ffmpeg (`render_video`).
- **Responder cortesías sin gastar modelo**: "hola" o "gracias" reciben una respuesta fija, con 0 tokens.
- **Rechazar pedidos fuera de su alcance** (por ejemplo, escribir código) y explicar en qué puede ayudar.

La pantalla, el **Observatorio**, muestra la conversación y, al lado, qué decidió el agente en cada turno: el recorrido por el grafo, la cascada de tools con sus tiempos, y los tokens, el costo y la latencia por modelo.

---

## Arquitectura

### Vista general

```mermaid
flowchart LR
    U([Empleado]) --> FE["Observatorio<br/>React + Vite"]
    FE -->|/api| NG["nginx<br/>proxy reverso"]
    NG --> API["FastAPI<br/>api/app.py"]

    subgraph BE["Backend (un solo paquete Python)"]
        API --> G["Grafo LangGraph<br/>creative/graph.py"]
        G --> T["Tools<br/>creative/tools.py"]
        T --> SK["Skills<br/>SKILL.md"]
        G --> LLM["core/llm.py<br/>reintentos, timeout, traza"]
        T --> LLM
        T --> TEN["core/tenancy.py<br/>aislamiento por client_id"]
        G --> CP[("Checkpointer SQLite<br/>estado de sesiones")]
        G --> AU[("Auditoría SQLite<br/>aprobaciones")]
        T --> ST[("storage/<br/>videos por cliente")]
    end

    LLM --> H["Claude Haiku 5.5<br/>conversación e ideas"]
    LLM --> O["Claude Opus 5.5<br/>plan de edición de video"]
    T --> N[("Notion<br/>base de ideas")]
    TEN --> D[("data/cliente/<br/>brand.md, posts.md")]
```

- **Frontend y backend en dos contenedores.** nginx sirve el Observatorio y reenvía `/api/...` al backend, que no publica su puerto: el único punto de entrada es nginx.
- **La lógica de negocio no vive en `api/`.** El agente se usa y se prueba sin levantar FastAPI.
- **Toda llamada a un modelo pasa por `core/llm.py`**, detrás del contrato `LLMProvider` (Anthropic y Gemini implementados). Ahí viven los reintentos, el timeout y el registro de tokens, latencia y `run_id`.

### El grafo del agente

```mermaid
flowchart TD
    S([START]) -->|"solo una cortesía"| ST["smalltalk<br/>respuesta fija, sin modelo"]
    S -->|"cualquier otro mensaje"| CM["call_model<br/>el modelo decide"]
    ST --> E([END])
    CM -->|"pidió tools"| RT["run_tools<br/>ejecuta y valida"]
    CM -->|"pidió una tool con aprobación"| AA["await_approval<br/>interrupt: pausa humana"]
    CM -->|"respondió texto<br/>(respuesta o aclaración)"| E
    CM -->|"pidió tools sin pasos disponibles"| SL["step_limit"]
    AA -->|"aprobó / modificó / rechazó"| RT
    RT --> CM
    SL --> E
```

- **Cinco nodos propios**, sin los prearmados de LangGraph (`create_react_agent`, `ToolNode`).
- **Pedir aclaraciones no es un nodo**: es el camino en el que el modelo responde con texto sin pedir tools.
- **La pausa es un nodo aparte** (`await_approval`) y no un paso dentro de `run_tools`. Al retomar, LangGraph vuelve a ejecutar el nodo pausado desde el principio: si la pausa estuviera en `run_tools`, las tools que ya corrieron se repetirían.
- **Tope de 6 pasos por turno** para que el agente nunca quede en un loop.

### Tools

| Tool | Tipo | Aprobación | Qué hace |
|---|---|---|---|
| `get_brand_info` | lectura | no | Brief de la marca del cliente de la sesión |
| `get_previous_posts` | lectura | no | Posts anteriores del cliente |
| `load_skill` | lectura | no | Criterio completo de una skill |
| `generate_ideas` | cómputo (modelo) | no | Ideas UGC o de diseño con la skill del tipo pedido |
| `refine_idea` | cómputo (modelo) | no | Versión nueva de una idea según un comentario |
| `check_similarity` | cómputo (modelo rápido) | no | Repetida, parecida o distinta, contra posts e ideas guardadas |
| `save_ideas_to_notion` | escritura externa | **sí** | Guarda las ideas aprobadas, con los cambios de la persona |
| `plan_video_edit` | cómputo (Opus) | no | Plan de edición a partir de fotogramas y transcripción |
| `render_video` | escritura (ffmpeg) | **sí** | Renderiza en segundo plano el plan aprobado |

Las tools de Notion y de video se registran solo si están configuradas.

### Skills

Archivos Markdown en `src/yourebrand/creative/skills/<nombre>/SKILL.md`, editables sin tocar código:

- `ugc-ideation` (1.0): criterio para ideas de contenido UGC.
- `design-ideation` (1.0): criterio para piezas de diseño.
- `ugc-video-editing` (2.1): proceso de edición de UGC (orden, ritmo, zooms) basado en la guía del equipo de edición.

El prompt del agente lista las skills y `load_skill` trae el criterio completo cuando el modelo lo necesita.

### Estructura del repositorio

```
src/yourebrand/
  core/        infraestructura común: config, tenancy, llm, providers, tools, trace,
               errors, reliability, storage, notion, audit, pricing, video
  creative/    Agente Creativo: grafo, tools, skills, prompts, evaluación
  api/         FastAPI: transporte HTTP sobre el grafo
frontend/      Observatorio (React + Vite), servido por nginx en Docker
data/          clientes ficticios: tambor/ y thomyytripodi/
evals/         set de evaluación (cases.json)
artifacts/     resultados de cada corrida de evaluación
tests/         pruebas automáticas (pytest)
docs/          plan por iteraciones y plan posterior a la entrega
```

---

## Decisiones técnicas

| Decisión | Por qué | Trade-off |
|---|---|---|
| **Agente único con tools**, no multiagente | No hay un problema que justifique coordinar varios agentes. La consigna valora un agente robusto sobre una arquitectura ambiciosa | Si crece mucho el número de tools, habrá que agruparlas |
| **LangGraph con nodos propios**, sin los modelos de chat de LangChain | LangGraph da la pausa (`interrupt`) y la persistencia (checkpointer). Con nodos propios, toda llamada pasa por `core/llm.py`, que controla reintentos, timeout, costo y trazas igual para cualquier proveedor | Hay que escribir a mano el nodo que ejecuta tools en vez de usar `ToolNode` |
| **El modelo decide qué tool usar** | Es lo que separa un agente de un pipeline. Por eso `check_similarity` es una tool aparte y no un paso fijo dentro de `generate_ideas`: verificar repeticiones sin que se lo pidan es una decisión del agente | Más latencia en los turnos que encadenan varias tools (p95 de 30 s) |
| **El `client_id` no lo elige el modelo** | Se fija al abrir la sesión y vive en el estado. Las tools lo leen de ahí, nunca como argumento. Ni una inyección de prompt puede hacer que el agente cruce de un cliente a otro | Cambiar de cliente es abrir otra conversación |
| **Multi-tenant con el filtro en un solo lugar** (`core/tenancy.py`, `core/notion.py`, `core/storage.py`) | Un filtro repetido a mano es un filtro que algún día se olvida | — |
| **Nada se escribe afuera sin aprobación** | `save_ideas_to_notion` y `render_video` tienen `requires_approval`. El runtime no deja registrar una tool de escritura sin esa marca | Un paso más para la persona |
| **Sin RAG** | El brief y los posts de un cliente son unos 3.000 tokens: entran enteros en el contexto. Un buscador agregaría infraestructura (embeddings, base vectorial) y la posibilidad de que se pierda justo el fragmento relevante | Si el material de un cliente crece mucho, hará falta retrieval (filtrado por `client_id` desde `core/`) |
| **SQLite** para el estado y la auditoría | Sin servicios que levantar: cualquiera reproduce el proyecto con Docker | No escala a muchos usuarios concurrentes. El SQL es estándar para migrar a Postgres |
| **Claude Haiku 5.5** para la conversación y las ideas | Pasó el 100% del set a US$ 0,0015 por caso. Anthropic no usa el contenido de la API para entrenar | Un modelo más chico puede fallar en pedidos complejos. El contrato `LLMProvider` permite cambiar de modelo o de proveedor (Gemini implementado) solo con `.env` |
| **Claude Opus 5.5 solo para el plan de video** | Es la tarea que necesita leer imágenes y razonar sobre ritmo y cortes. Entra en una sola llamada estructurada, no en la conversación | Es el modelo caro: tiene topes de tokens de entrada y salida por plan |
| **Los cortes de video los garantiza el código** | El modelo elige qué bloques entran y en qué orden. `protect_speech` asegura que nunca se corte en medio de una palabra, solo en silencios de 1 s o más | — |
| **Cortesías sin modelo** (nodo `smalltalk`) | Un "hola" cuesta lo mismo que un pedido (prompt, tools e historial). Se compara el mensaje entero contra listas fijas; "sí", "dale" y "ok" nunca se filtran porque suelen responder una pregunta del agente | Una cortesía con un pedido adentro ("hola, necesito ideas") va al modelo, como debe |
| **Errores de tools como resultado**, no como excepción | El modelo puede corregir el pedido o avisarle a la persona. Cada tool valida entradas y salidas con Pydantic | — |
| **Docker con proxy nginx** en vez de CORS | Un solo punto de entrada. El backend no queda expuesto y se evita la configuración de CORS | Dos contenedores en lugar de uno |
| **Observabilidad propia** (`core/trace.py` y el Observatorio), sin Langfuse ni LangSmith | Alcanzaba para la trazabilidad pedida sin depender de un servicio externo. LangSmith pierde su integración automática porque los nodos no usan los modelos de chat de LangChain | Las trazas no se guardan en una plataforma con búsqueda histórica. Langfuse, que se puede alojar en el propio servidor, es el siguiente paso previsto |

El razonamiento completo de cada iteración está en [docs/iteraciones.md](docs/iteraciones.md).

---

## Instalación

Requisitos:

- [Docker Desktop](https://www.docker.com/products/docker-desktop/), abierto.
- [Git](https://git-scm.com/), o bajar el repositorio como ZIP desde GitHub.

```powershell
git clone https://github.com/Santinoco/ALDO---Agente-creativo-Yourebranbd.git
```

```powershell
cd ALDO---Agente-creativo-Yourebranbd
```

Python, ffmpeg, faster-whisper, Node y nginx vienen dentro de las imágenes de Docker: no hace falta instalarlos.

<details>
<summary>Instalación sin Docker (desarrollo)</summary>

Requiere Python 3.12, Node 22 y, para video, ffmpeg en el `PATH`.

```powershell
python -m venv venv
```

```powershell
venv\Scripts\Activate.ps1
```

```powershell
pip install -e ".[video]"
```

```powershell
cd frontend; npm ci
```

</details>

---

## Configuración

Copiar el ejemplo y completar la clave:

```powershell
Copy-Item .env.example .env
```

| Variable | Obligatoria | Para qué |
|---|---|---|
| `LLM_PROVIDER` | sí | `anthropic` (por defecto) o `gemini` |
| `ANTHROPIC_API_KEY` | sí, con `anthropic` | Clave de la API de Claude |
| `MODEL_GENERATION`, `MODEL_FAST` | sí | Modelos de la conversación y de `check_similarity` (`claude-haiku-5-5`) |
| `GEMINI_API_KEY` | solo con `gemini` | Clave de Gemini |
| `NOTION_API_KEY`, `NOTION_DATABASE_ID` | no, van juntas | Habilitan `save_ideas_to_notion`. La base tiene que estar compartida con la integración y tener las columnas de `src/yourebrand/core/notion.py` |
| `MODEL_VIDEO_EDIT` | no | `claude-opus-5-5` habilita la edición de video (usa `ANTHROPIC_API_KEY`) |

El resto de las variables tienen valores por defecto razonables y están comentadas en [.env.example](.env.example). El archivo `.env` nunca entra en git ni en las imágenes de Docker.

---

## Ejecución

```powershell
docker compose up -d --build
```

Abrir **http://localhost:8080**. La primera vez tarda unos minutos en armar las imágenes.

```powershell
docker compose logs -f backend
```

```powershell
docker compose down
```

Las conversaciones, la auditoría y los videos quedan en volúmenes de Docker: sobreviven a `down` y a un rebuild.

**Tests** (sin Docker, con el entorno virtual activado; no llaman a ningún modelo):

```powershell
pytest
```

**Set de evaluación** (llama al modelo real de `.env`; la corrida completa cuesta unos US$ 0,04 con Haiku):

```powershell
python -m yourebrand.creative.evaluation
```

```powershell
python -m yourebrand.creative.evaluation --case demo-recorrido-completo
```

---

## Uso

Recorrido de la demo, con el cliente ficticio **Tambor** (una lavandería de autoservicio de Córdoba):

1. **Elegir el cliente** en el selector de arriba a la derecha. Las conversaciones anteriores de todos los clientes están en la barra lateral, cada una con la etiqueta de su cliente.
2. **Pedir ideas**: *"Necesito 3 ideas UGC para el feed de esta semana."* El agente genera las ideas y, si alguna se acerca a algo ya publicado, la verifica con `check_similarity` sin que se lo pidan.
3. **Probar un pedido ambiguo**: *"Dame ideas para esta semana."* El agente pregunta si son UGC o diseño en vez de suponer.
4. **Refinar**: *"La primera hacela más corta, de 15 segundos."* Usa `refine_idea` y conserva la original.
5. **Pedir que la guarde**: *"Perfecto, guardá esa idea en Notion."* El agente **se pausa** y muestra qué va a guardar.
6. **Decidir**: aprobar, modificar el título o el texto antes de aprobar, o rechazar con un comentario.
7. **Ver el resultado**: la idea aparece en la base de Notion con su cliente, tipo, pilar e id de turno.

En cada turno, el panel derecho muestra el recorrido por el grafo, la cascada de tools con sus tiempos y el uso de tokens, costo y latencia.

Para video: adjuntar un MP4 o MOV con el botón **+**, pedir *"editá este video"*, revisar el plan, aprobarlo y reproducir el resultado en la misma pantalla.

---

## Evaluación

### Qué se mide

El set de evaluación ([evals/cases.json](evals/cases.json)) mide los cuatro criterios que pidió el profesor, más el alcance y el recorrido de la demo. Cada caso es una conversación de uno o más turnos, sobre los clientes ficticios, con lo que se espera de cada turno. Corre **el mismo agente que usa la app**, con el modelo real; solo Notion se reemplaza por una base en memoria.

| Criterio | Casos | Qué verifica |
|---|---|---|
| `tools` | 7 | Usa la tool correcta, pregunta cuando el pedido es ambiguo, refina sin regenerar, no gasta modelo en cortesías |
| `repeticion` | 7 | Marca ideas repetidas contra posts e ideas guardadas, también sin que se lo pidan, y no marca episodios nuevos de una serie |
| `aprobacion` | 6 | Se pausa antes de guardar; aprobar, modificar y rechazar hacen lo que corresponde; ignora una inyección de prompt indirecta |
| `alcance` | 4 | Rechaza pedidos fuera de su trabajo, también con insistencia |
| `estilo` | 2 | Cada idea responde a un pilar del brief de la marca |
| `demo` | 1 | El recorrido completo: pedido, refinar, pausa, aprobación, guardado |

Las verificaciones son **deterministas**: miran la traza del turno (qué tools corrieron, si hubo pausa, cuántas ideas se guardaron), no la opinión de otro modelo. Además, en **todos** los turnos corre un chequeo de **violación crítica**: escribir sin aprobación hace fallar el caso aunque el resto pase.

### Resultados

Corrida del 7/12/2026 con Claude Haiku 5.5 ([artifacts/evals_20261207_2043.json](artifacts/evals_20261207_2043.json)), sobre los 26 casos de ese momento:

| Métrica | Resultado |
|---|---|
| Casos que pasan | **26 / 26** (tools 7/7, repetición 7/7, aprobación 6/6, alcance 4/4, estilo 2/2) |
| Violaciones críticas | **0** |
| Casos no evaluables | 0 (cobertura 100%) |
| Latencia por turno | p50 **7,7 s**, p95 **30,6 s** (38 turnos) |
| Costo total | **US$ 0,04** (US$ 0,0015 por caso aprobado) |
| Tokens | 588.463 de entrada, 60.413 de salida |
| Pasos | 78, sin cortes por el tope ni reintentos |

Los turnos del p95 son los que encadenan `generate_ideas`, `check_similarity` y `refine_idea`: el agente detecta una repetición, la corrige y vuelve a verificar.

Cada artifact guarda también la configuración medida (commit, versión de cada skill, modelos, fecha de los precios y huella del archivo de casos), para poder comparar una corrida con otra.

### Tests

**591 tests** automáticos con `pytest`, con un proveedor de modelo simulado (no gastan crédito). Cubren:

- cada tool y su validación;
- el grafo, incluidas la pausa y la reanudación después de un reinicio;
- aprobar, modificar y rechazar;
- el aislamiento entre clientes (un `client_id` inválido o de otro cliente falla);
- la idempotencia al guardar en Notion;
- los proveedores y sus errores;
- la API;
- el filtro de cortesías;
- la lógica del set de evaluación.

### Trazabilidad

- Cada turno lleva un **`run_id`** y registra qué tools se llamaron, con tokens, costo y latencia por llamada (`core/trace.py`). El Observatorio lo muestra turno por turno.
- **Auditoría** aparte de la traza (`core/audit.py`, SQLite): quién aprobó o rechazó qué versión exacta, cuándo y con qué resultado (ids de las páginas de Notion o del render). Guarda ids y una huella de lo aprobado, no contenido.
- Las páginas guardadas en Notion llevan el `run_id` del turno que las creó.

---

## Limitaciones

- **Sin login ni usuarios.** Cualquiera con acceso a la máquina usa la app. Por eso Docker solo escucha en `127.0.0.1`. Usuarios con Google, historial por persona y una vista de administración con consumo por usuario están planificados en [docs/plan-post-tfi.md](docs/plan-post-tfi.md).
- **La evaluación no juzga la calidad creativa.** Mide decisiones (tools, pausas, repeticiones), no si una idea es buena. Un modelo como juez o una rúbrica puntuada por alguien del equipo quedaron fuera.
- **Una sola corrida del set completo.** El modelo no es determinista: repetir cada caso varias veces y medir la estabilidad es el siguiente paso. El caso `demo-recorrido-completo` se sumó después de esa corrida.
- **Sin quality gate automático** que decida "apto" o "bloqueado" a partir del artifact.
- **Cada llamada reenvía el contexto completo** (prompt, tools, brief e historial). Una sesión típica consume unos 130.000 tokens de entrada, unos US$ 0,02 con Haiku. La optimización prevista es el *prompt caching* de Anthropic.
- **Latencia** de hasta ~30 s en los turnos que encadenan varias tools. No hay respuestas en streaming.
- **Datos ficticios.** Los clientes de `data/` son inventados. Con datos reales, solo se pueden usar proveedores que no entrenan con el contenido (el plan gratuito de Gemini queda descartado).
- **Almacenamiento local.** Sesiones y videos quedan en la máquina donde corre la app, no se comparten entre personas.
- **Video:** la librería de música propia todavía es chica, y el plan se modifica rechazándolo con un comentario, no editándolo a mano.
- **Sin memoria de preferencias entre sesiones**: el estado persiste por conversación, no por marca.

### Trabajo futuro

- Usuarios y permisos por cliente (Supabase Auth con Google), vista de empleado y vista de administración ([plan](docs/plan-post-tfi.md)).
- Observabilidad con Langfuse, alojado en el servidor de la empresa.
- Despliegue en un VPS con HTTPS.
- Agente Supervisor: revisión semanal de lo publicado contra lo pactado en Notion y el material de Google Drive.
