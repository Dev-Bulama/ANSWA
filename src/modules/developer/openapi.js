/** OpenAPI 3.1 description of the public REST API (/api/v1). Rendered at /developers. */
import { SCOPES } from './keys.js';

const list = (ref) => ({
  type: 'object',
  properties: {
    data: { type: 'array', items: { $ref: `#/components/schemas/${ref}` } },
    page: { type: 'integer' },
    per: { type: 'integer' },
    total: { type: 'integer' },
  },
});
const paging = [
  { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
  { name: 'per', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
];
const op = (summary, scope, extra = {}) => ({
  summary,
  'x-scope': scope,
  security: [{ bearer: [] }],
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: extra.schema ?? {} } } },
    401: { description: 'Missing or invalid key' },
    403: { description: `The key lacks the ${scope} scope` },
    429: { description: 'Too many requests (120 per minute per key)' },
  },
  ...extra.op,
});

export function openApiSpec({ baseUrl, brand }) {
  return {
    openapi: '3.1.0',
    info: {
      title: `${brand} API`,
      version: '1.0.0',
      description:
        'Read your contacts, conversations, orders, products and bookings, and push leads in from any form or app. Authenticate with an API key from Integrations → Developer API: `Authorization: Bearer sk_live_…`. Errors look like `{"error":{"code","message"}}`. For events (new lead, order paid…) use signed webhooks from the Integrations page.',
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
      schemas: {
        Contact: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: ['string', 'null'] },
            email: { type: ['string', 'null'] },
            phone: { type: ['string', 'null'] },
            lifecycle: { type: 'string', enum: ['visitor', 'lead', 'customer'] },
            leadScore: { type: 'integer' },
            source: { type: ['string', 'null'] },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        Conversation: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            status: { type: 'string' },
            channel: { type: 'string' },
            contactId: { type: ['string', 'null'] },
            lastMessageAt: { type: ['string', 'null'] },
            createdAt: { type: 'string' },
          },
        },
        Message: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            direction: { type: 'string', enum: ['in', 'out'] },
            sender: { type: 'string', enum: ['contact', 'bot', 'agent', 'system'] },
            body: { type: ['string', 'null'] },
            createdAt: { type: 'string' },
          },
        },
        Order: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            number: { type: 'integer' },
            status: { type: 'string' },
            paymentStatus: { type: 'string' },
            total: { type: 'integer', description: 'Minor units (kobo, cents)' },
            currency: { type: 'string' },
            createdAt: { type: 'string' },
          },
        },
        Product: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            kind: { type: 'string' },
            price: { type: 'integer' },
            currency: { type: 'string' },
            status: { type: 'string' },
          },
        },
        Booking: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            status: { type: 'string' },
            startsAt: { type: 'string' },
            endsAt: { type: 'string' },
            customerName: { type: ['string', 'null'] },
            service: { type: ['string', 'null'] },
          },
        },
      },
    },
    'x-scopes': SCOPES,
    paths: {
      '/me': { get: op('The workspace this key belongs to and its scopes', 'any') },
      '/contacts': {
        get: op('List contacts (newest first)', 'contacts:read', {
          schema: list('Contact'),
          op: {
            parameters: [
              ...paging,
              {
                name: 'q',
                in: 'query',
                schema: { type: 'string' },
                description: 'Search name, email or phone',
              },
            ],
          },
        }),
        post: op(
          'Create a contact, or send a lead (the AI follows up like any other lead)',
          'contacts:write',
          {
            op: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        name: { type: 'string' },
                        email: { type: 'string' },
                        phone: {
                          type: 'string',
                          description: 'International format, e.g. +2348031234567',
                        },
                        company: { type: 'string' },
                        note: { type: 'string' },
                      },
                    },
                  },
                },
              },
            },
          },
        ),
      },
      '/contacts/{id}': {
        get: op('One contact', 'contacts:read', {
          op: {
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          },
        }),
      },
      '/conversations': {
        get: op('List conversations', 'conversations:read', {
          schema: list('Conversation'),
          op: {
            parameters: [
              ...paging,
              {
                name: 'status',
                in: 'query',
                schema: { type: 'string', enum: ['open', 'pending', 'snoozed', 'closed'] },
              },
            ],
          },
        }),
      },
      '/conversations/{id}/messages': {
        get: op('Messages of a conversation (oldest first, last 200)', 'conversations:read', {
          op: {
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          },
        }),
      },
      '/orders': {
        get: op('List orders', 'orders:read', {
          schema: list('Order'),
          op: {
            parameters: [
              ...paging,
              { name: 'status', in: 'query', schema: { type: 'string' } },
              { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' } },
            ],
          },
        }),
      },
      '/products': {
        get: op('List products', 'products:read', {
          schema: list('Product'),
          op: { parameters: paging },
        }),
      },
      '/bookings': {
        get: op('List bookings', 'bookings:read', {
          schema: list('Booking'),
          op: {
            parameters: [
              ...paging,
              { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
            ],
          },
        }),
      },
      '/analytics/summary': {
        get: op('Revenue and activity for a period', 'analytics:read', {
          op: {
            parameters: [
              {
                name: 'range',
                in: 'query',
                schema: { type: 'string', enum: ['7d', '30d', '90d'] },
              },
            ],
          },
        }),
      },
    },
  };
}
