"""Context-aware assistant: deterministic intent routing, structured replies, proposals, providers."""
from .providers import AssistantProvider, ClaudeProvider, MockProvider, Unsupported, make_provider
from .service import AssistantService

__all__ = ["AssistantProvider", "AssistantService", "ClaudeProvider", "MockProvider", "Unsupported", "make_provider"]
