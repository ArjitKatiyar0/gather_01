export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

export function errorHandler(error, request, response, next) {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof HttpError) {
    response.status(error.status).json({
      error: { code: error.code, message: error.message }
    });
    return;
  }

  if (error.type === "entity.too.large") {
    response.status(413).json({
      error: { code: "REQUEST_TOO_LARGE", message: "The request is too large." }
    });
    return;
  }

  if (error.type === "entity.parse.failed") {
    response.status(400).json({
      error: { code: "INVALID_JSON", message: "The request body must be valid JSON." }
    });
    return;
  }

  if (error.name === "MulterError" || error.code === "LIMIT_FILE_SIZE") {
    const tooLarge = error.code === "LIMIT_FILE_SIZE";
    response.status(tooLarge ? 413 : 400).json({
      error: {
        code: tooLarge ? "MEDIA_TOO_LARGE" : "INVALID_UPLOAD",
        message: tooLarge
          ? "Media files must be 20 MB or smaller."
          : "Upload one photo or video at a time."
      }
    });
    return;
  }

  if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
    response.status(409).json({
      error: { code: "CONFLICT", message: "That record already exists." }
    });
    return;
  }

  console.error("Unhandled request error:", error);
  response.status(500).json({
    error: { code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." }
  });
}
