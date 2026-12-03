# HarvestLedger Supplier Stock Exchange
Initial backend service baseline built with TypeScript, Node.js,
Fastify, PostgreSQL and Vitest.
## Requirements
- Node.js 20 or later
- npm
- PostgreSQL (for future database integration)
## Installation
npm install
## Development
npm run dev
The service starts on port 3000 by default.
## Health Check
GET http://localhost:3000/health
Expected response:
{
  "status": "ok"
}
## Production Build
npm run build
npm start
## Tests
npm test
## Coverage
npm run coverage
## Environment
The application supports the PORT environment variable.
No real credentials or secrets are committed.
