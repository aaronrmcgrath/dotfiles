# Project Security

> Define project-specific security policies, requirements, and known risks.
> Used by the security-reviewer agent during review cycles.

## Authentication

- {{ e.g., Laravel Sanctum for SPA + API tokens for third-party }}

## Authorization

- {{ e.g., Role-based access control (admin, user, guest) }}

## Sensitive Data Handling

- {{ e.g., PII encrypted at rest, GDPR compliance }}

## Rate Limiting

- {{ e.g., 60 requests/min for auth endpoints, 1000/min for public API }}

## Known Risks

- {{ e.g., Legacy payment gateway without tokenization — migration planned Q2 }}

## Compliance

- {{ e.g., SOC2, GDPR, HIPAA — list what applies }}

## Allowed Dependencies

- {{ e.g., No external JS libraries in payment flow }}

## Forbidden Patterns

- {{ e.g., Raw SQL queries, eval(), inline scripts }}
