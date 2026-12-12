# Plan después del TFI: usuarios, vista de empleado y vista de admin

Planificado el 7/12/2026. **No se construye nada de esto antes de la entrega del 14/12**: la rúbrica no lo evalúa y tocar el backend a días de entregar pone en riesgo el funcionamiento de punta a punta. En el README del TFI va como limitación y trabajo futuro.

## Objetivo

Que el equipo de Yourebrand use la app en el VPS (ver despliegue en Docker), cada uno con su cuenta:

- **Empleado**: chatea con el agente, ve el historial, crea sesiones nuevas y retoma las viejas. No ve trazas, tokens ni costos.
- **Admin**: ve todos los usuarios, su consumo y sus sesiones; entra a los datos de cada uno; ordena por consumo, actividad y uso (qué tools, qué clientes) para analizar cómo se usa el sistema.

El Observatorio actual queda como herramienta del admin: el "ver la sesión por dentro".

## Lo que ya existe y se aprovecha

- Sesiones persistidas y retomables: tabla `agent_sessions`, checkpointer de LangGraph, `GET /sessions` y `GET /sessions/{id}`. Falta de quién es cada sesión.
- Aislamiento por `client_id` en `core/tenancy.py`: los permisos por usuario se suman ahí, en un solo lugar.
- Auditoría de aprobaciones (`core/audit.py`, tabla `audit_events`): alimenta el "para qué lo usan".
- `core/llm.py` ya mide tokens, costo y latencia por llamada con `run_id`. Hoy queda en la traza; falta guardarlo consultable.

## Autenticación: Google OAuth con Supabase Auth

Google es el método de login; Supabase lo gestiona.

1. El empleado toca "Entrar con Google".
2. Google confirma la identidad a Supabase (OAuth).
3. Supabase crea o encuentra el usuario y entrega su propio token (JWT).
4. FastAPI valida ese token en cada petición con una dependencia `current_user`. El backend nunca guarda contraseñas ni habla con Google.

Configuración: activar el proveedor Google en Supabase con el Client ID y el Secret de Google Cloud.

**Quién entra**: OAuth autentica a cualquier cuenta de Google, así que el backend acepta solo a los usuarios que el admin dio de alta en `users` (invitación). Sirve también si alguien usa Gmail personal. Se decide en el backend, nunca en el frontend.

Alternativa descartada: OAuth directo desde FastAPI (Authlib) con tokens propios. Es viable, pero hay que escribir y mantener la emisión, la expiración y el cierre de sesión. Supabase ya está en el plan para la base, y Auth viene incluido.

## Autorización

- Autenticación ("¿quién sos?") es HTTP: vive en `api/`.
- Autorización ("¿podés usar este cliente o ver esta sesión?") es lógica de negocio: vive en `accounts/`, y el filtro por cliente sigue en `core/tenancy.py`. Así el agente se sigue probando sin FastAPI.
- Roles: `employee` y `admin`.
- Ocultar un botón en el frontend no es autorización: cada endpoint verifica en el backend.

## Datos: de SQLite a Postgres (Supabase)

Con varios usuarios a la vez, todo pasa a una sola base Postgres: usuarios, sesiones, auditoría, consumo y checkpoints (LangGraph tiene checkpointer para Postgres; el agente no cambia). Los videos siguen en el disco del VPS, en un volumen; Supabase Storage solo si hace falta.

| Tabla | Para qué |
|---|---|
| `users` | Perfil, email, rol (`employee` o `admin`), alta y estado |
| `user_clients` | Qué clientes puede usar cada empleado |
| `agent_sessions` + `user_id` | De quién es cada sesión |
| `usage_events` | Una fila por llamada al modelo (ver abajo) |
| `audit_events` + `user_id` | Quién aprobó o rechazó cada acción |

### Registro de consumo

`usage_events`: `at`, `user_id`, `client_id`, `thread_id`, `run_id`, `tool`, `tier`, `model`, `input_tokens`, `output_tokens`, `cost_usd`, `latency_ms`.

Se escribe desde un solo lugar, `core/llm.py` (o su sucesor en `ai/`), que ya tiene esos datos. "Quién gastó más", "el más activo" o "qué tool usa cada uno" pasan a ser consultas SQL.

## API separada por rol

- `/api/...` (empleado, filtrado por `current_user`):
  - sus sesiones (lista con título, cliente y fecha);
  - crear una y retomarla;
  - el historial del chat sin trazas;
  - mensajes, aprobaciones y videos, como hoy.
- `/api/admin/...` (solo rol `admin`):
  - usuarios con totales, ordenables por costo, turnos, sesiones y última actividad, con filtro por fechas y cliente;
  - detalle de un usuario y sus sesiones;
  - cualquier sesión con su traza completa (el Observatorio);
  - métricas generales: costo por día, por cliente, por tool y por modelo;
  - alta y baja de usuarios y su asignación de clientes.

## Frontend: una sola app con dos áreas

Una sola app React, con rutas según el rol. Comparten el login, los componentes del chat y el cliente de la API.

- **Empleado**:
  - barra lateral con sus sesiones y un botón "Nueva";
  - chat con el historial completo;
  - tarjetas de aprobar, modificar o rechazar;
  - subida de video y estado del render.
- **Admin**:
  - tabla de usuarios ordenable;
  - detalle por usuario;
  - gráficos de uso;
  - el Observatorio actual para inspeccionar cualquier sesión.

## Reorganización del paquete

Hoy `core/` mezcla la infraestructura general con la de IA y medios. Con usuarios y más agentes se separa. Es el primer paso de esta fase, porque mover archivos cambia muchos imports.

```
src/yourebrand/
  core/          general: config, errors, tenancy, db, storage, audit
  ai/            modelos: llm, providers/, tools, trace, pricing, reliability
  media/         video_prep, transcription, media
  integrations/  notion (después Drive, Fathom...)
  accounts/      usuarios, roles, permisos por cliente, consumo
  creative/      Agente Creativo
  supervisor/    (después)
  api/           HTTP: validar el JWT, rutas de empleado, rutas de admin
```

Reglas:

- Las dependencias van en una sola dirección: `api → creative/accounts → ai/media/integrations → core`. `core/` no importa de nadie del proyecto. Hoy ya se cumple: `core/` no importa de `creative/` ni de `api/`.
- Monolito modular: un paquete, un `pyproject.toml`, un contenedor. Nada de microservicios mientras no haya un problema que los justifique.

## Orden

1. Reorganizar el paquete (`core/`, `ai/`, `media/`, `integrations/`).
2. Postgres en Supabase y Supabase Auth con Google; tabla `users` e invitaciones.
3. `user_id` en sesiones y auditoría; autorización por usuario y cliente.
4. Vista de empleado: sesiones, historial y chat.
5. Tabla `usage_events`, escrita desde `core/llm.py`.
6. Vista de admin: usuarios, consumo, sesiones y métricas.
7. Despliegue en el VPS con HTTPS y dominio.

La vista de empleado va antes que la de admin porque es la que destraba que el equipo use la app, y el admin necesita datos acumulados para que sirva.

## Decisiones pendientes

1. ¿Login solo con Google, o también con email y contraseña?
2. ¿Cada empleado ve todos los clientes o solo los asignados?
3. ¿Las sesiones son privadas de cada empleado o las ve todo el equipo de ese cliente?
4. ¿Hay más admins además del autor?
5. ¿Tope de gasto por usuario (por ejemplo, US$ X por mes)?

## Privacidad

- Si el admin puede leer las conversaciones de los empleados, hay que avisarles.
- Con datos reales de clientes, solo proveedores cuyos términos no usen el contenido para entrenar. El plan gratuito de Gemini queda descartado.
- Datos reales nunca en `data/` ni en git; las claves solo en el `.env` del VPS.
