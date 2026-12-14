from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

CODES = {400: "INPUT_INVALID", 401: "UNAUTHORIZED", 404: "STUDY_NOT_FOUND", 409: "CONFLICT", 422: "INPUT_INVALID",
         502: "STORAGE_UNAVAILABLE", 503: "NOT_READY"}
RETRYABLE = {502, 503}


def for_platform(path: str) -> bool:
    return path.startswith("/api/v1/") and not path.startswith("/api/v1/viewer")


def error_body(status: int, detail) -> dict:
    problems = None
    if isinstance(detail, dict):
        problems = detail.get("problems")
        message = str(detail.get("message") or detail)
    elif isinstance(detail, list):
        message = "; ".join(f"{'.'.join(str(x) for x in d.get('loc', [])[1:])}: {d.get('msg', '')}".lstrip(": ")
                            for d in detail if isinstance(d, dict))
    else:
        message = str(detail)
    error = {"code": CODES.get(status, "INTERNAL"), "message": message, "retryable": status in RETRYABLE}
    if problems:
        error["problems"] = problems
    return {"error": error}


async def http_error(request: Request, exc: HTTPException):
    if not for_platform(request.url.path):
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=getattr(exc, "headers", None))
    return JSONResponse(error_body(exc.status_code, exc.detail), status_code=exc.status_code)


async def validation_error(request: Request, exc: RequestValidationError):
    if not for_platform(request.url.path):
        return JSONResponse({"detail": exc.errors()}, status_code=422)
    return JSONResponse(error_body(422, list(exc.errors())), status_code=422)
