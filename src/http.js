import { json } from 'express';

const parseJson = json({ limit: '16kb' });

export class Problem extends Error {
  constructor(status, code, title, details = {}) {
    super(title);
    this.body = {
      type: `https://api.bookbox.example/problems/${code.replaceAll('_', '-')}`,
      title,
      status,
      code,
      ...details,
    };
  }
}

export function notFound(title = 'Ресурс не найден') {
  return new Problem(404, 'not_found', title);
}

export function unauthorized() {
  return new Problem(401, 'unauthorized', 'Требуется аутентификация');
}

export function parseInput(schema, input, status = 422) {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const errors = parsed.error.issues.map(({ path, message }) => ({ field: path.join('.') || 'body', message }));
  throw status === 400
    ? new Problem(400, 'bad_request', 'Некорректный запрос', { errors })
    : new Problem(422, 'validation_failed', 'Проверьте поля запроса', { errors });
}

export function location(request, suffix) {
  return `${request.protocol}://${request.get('host')}${request.baseUrl}${suffix}`;
}

function unsupportedMediaType() {
  return new Problem(415, 'unsupported_media_type', 'Требуется JSON в кодировке UTF-8');
}

export function jsonBody(request, response, next) {
  if (request.is('application/json') === false) throw unsupportedMediaType();
  return parseJson(request, response, next);
}

export function handleError(error, _request, response, next) {
  if (response.headersSent) return next(error);

  let problem = error;
  if (error.type === 'entity.parse.failed') {
    problem = new Problem(400, 'bad_request', 'Некорректный JSON');
  } else if (error.type === 'entity.too.large') {
    problem = new Problem(413, 'payload_too_large', 'Запрос слишком большой');
  } else if (error.status === 415) {
    problem = unsupportedMediaType();
  } else if (error.status === 400) {
    problem = new Problem(400, 'bad_request', 'Некорректный запрос');
  } else if (!(error instanceof Problem)) {
    console.error(error);
    problem = new Problem(500, 'internal_error', 'Ошибка сервера');
  }

  if (problem.body.status === 401) response.set('WWW-Authenticate', 'Bearer');
  response.status(problem.body.status).type('application/problem+json').json(problem.body);
}
