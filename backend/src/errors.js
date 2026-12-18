export class AppError extends Error {
    statusCode;
    code;
    details;
    constructor(statusCode, code, message, details) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
        this.name = new.target.name;
    }
}
export class NotFoundError extends AppError {
    constructor(message) {
        super(404, 'NOT_FOUND', message);
    }
}
export class ConflictError extends AppError {
    constructor(message, details) {
        super(409, 'CONFLICT', message, details);
    }
}
export class ValidationError extends AppError {
    constructor(message, details) {
        super(400, 'VALIDATION_ERROR', message, details);
    }
}
export class InsufficientStockError extends AppError {
    constructor(message, details) {
        super(409, 'INSUFFICIENT_STOCK', message, details);
    }
}
