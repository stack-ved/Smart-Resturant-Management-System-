# Smart Restaurant Management & Dine-In Ordering System

A production-quality, offline-first, single-restaurant management and dine-in ordering system connecting four synchronized interfaces:

1. **Customer Ordering Website** (`/t/:qrToken`, `/reserve`)
2. **Chef / Kitchen Dashboard** (`/kitchen`)
3. **Waiter Dashboard** (`/waiter`)
4. **Owner / Admin Dashboard** (`/admin`)

## Quick Start

### Prerequisites
- Node.js `>= 22.12` (uses built-in `node:sqlite`)
- npm `>= 10`

### Install & Build
```bash
npm install
npm run build
```

### Run in Development
Terminal 1 (Backend API + Socket.IO on `:4000`):
```bash
npm run dev
```
Terminal 2 (Frontend Vite PWA on `:5173`):
```bash
npm run dev:client
```

### Bootstrap Primary Owner Account
On initial database initialization, if no primary owner exists, a bootstrap Primary Owner account is created:
- **Username**: `owner` (override via `BOOTSTRAP_OWNER_USERNAME`)
- **PIN**: `1234` (override via `BOOTSTRAP_OWNER_PIN` — change immediately after first login)

### Run Tests & Typecheck
```bash
npm run typecheck
npm run test
```
