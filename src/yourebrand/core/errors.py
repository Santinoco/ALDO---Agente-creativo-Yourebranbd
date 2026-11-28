"""Errores de los servicios externos: modelos y Notion.

Cada módulo que usa un SDK (core/providers/, core/notion.py) traduce sus
excepciones a estos tipos. El resto del sistema solo conoce estos: nunca
captura un error de un SDK.
"""


class TransientError(Exception):
    """Falla temporal de un servicio externo. `call_with_retry` la reintenta.

    Es la base común de las fallas temporales de los modelos y de Notion: los
    reintentos son los mismos para todos, pero un error de Notion no es un
    error del modelo (LLMError).
    """

    # Espera que pide el servicio antes de reintentar, si la informa.
    retry_after_seconds: float | None = None


class LLMError(Exception):
    """Error base de la capa de modelos."""


class ProviderConfigurationError(LLMError):
    """Clave inválida, sin permiso o modelo inexistente. No se reintenta."""


class InvalidRequestError(LLMError):
    """El proveedor rechazó el pedido por estar mal armado. No se reintenta."""


class TransientProviderError(LLMError, TransientError):
    """Falla temporal del proveedor. Se puede reintentar."""


class RateLimitError(TransientProviderError):
    """El proveedor rechazó la llamada por límite de uso."""

    def __init__(self, message: str, *, retry_after_seconds: float | None = None) -> None:
        super().__init__(message)
        self.retry_after_seconds = retry_after_seconds


class ProviderTimeoutError(TransientProviderError):
    """La llamada superó el tiempo máximo permitido."""


class BudgetExceededError(LLMError):
    """El pedido supera el tope de tokens de entrada: se corta antes de llamar, sin gastar."""


class LLMOutputError(LLMError):
    """La llamada terminó pero su salida no se puede usar."""


class TruncatedOutputError(LLMOutputError):
    """La respuesta se cortó por llegar a max_tokens."""


class RefusedOutputError(LLMOutputError):
    """El modelo se negó a responder."""


class InvalidOutputError(LLMOutputError):
    """La respuesta no cumple el schema pedido."""


class NotionError(Exception):
    """Error base de Notion (ver core/notion.py)."""


class NotionConfigurationError(NotionError):
    """Clave inválida, base inexistente o no compartida con la integración. No se reintenta."""


class NotionRequestError(NotionError):
    """Notion rechazó el pedido, por ejemplo por una columna con otro nombre o tipo. No se reintenta."""


class TransientNotionError(NotionError, TransientError):
    """Falla temporal de Notion: límite de uso, error del servidor, timeout o red. Se puede reintentar."""

    def __init__(self, message: str, *, retry_after_seconds: float | None = None) -> None:
        super().__init__(message)
        self.retry_after_seconds = retry_after_seconds
