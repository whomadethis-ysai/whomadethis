"""Pilot-only model picker: the models a writer may pick (app/model_catalog.py).

Off (no BEDROCK_MODEL_CHOICES, or a deployed env without BEDROCK_MODEL_ID) -> an empty list
and no default; the editor then shows no picker and sends no "model".
"""

from fastapi import APIRouter, Depends

from app import llm
from app.deps import current_member

router = APIRouter()


@router.get("/models")
def list_models(member_id: str = Depends(current_member)):
    default = llm.default_choice()
    return {
        "models": [
            {
                "id": m.id,
                "label": m.label,
                "provider": m.provider,
                "region": m.region,
                "expensive": m.expensive,
            }
            for m in llm.choices()
        ],
        "default": default.id if default else None,
    }
