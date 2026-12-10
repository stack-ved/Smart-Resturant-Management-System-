# 🍽️ Smart Restaurant Management System
🌐 **Live Website:** [Open Smart Restaurant Management System](https://smart-restaurant-management-system-flax.vercel.app/)
### A Modern, Offline-First Restaurant Management & Dine-In Ordering Platform

<p align="center">
  **One Restaurant. One Smart Platform. Complete Control.**
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Project-RMS-blue?style=for-the-badge" alt="RMS"/>
  <img src="https://img.shields.io/badge/TypeScript-Strict-blue?style=for-the-badge&logo=typescript" alt="TypeScript"/>
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react" alt="React"/>
  <img src="https://img.shields.io/badge/Node.js-24-green?style=for-the-badge&logo=node.js" alt="Node.js"/>
  <img src="https://img.shields.io/badge/PWA-Offline%20First-purple?style=for-the-badge" alt="PWA"/>
</p>

---

## 📖 Overview

The **Smart Restaurant Management System (RMS)** is a comprehensive digital platform designed to simplify and modernize restaurant operations.

It connects customers, kitchen staff, waiters, and restaurant owners through a unified application, making restaurant management faster, more organized, and more efficient.

From QR-based ordering and kitchen order tracking to billing, reservations, inventory, and reporting, RMS brings essential restaurant operations into one platform.

**Built for a single restaurant, with an offline-first architecture and synchronized interfaces.**

## ✨ Key Features

### 👨‍🍳 Four Connected Interfaces

| Interface | Main capabilities |
|---|---|
| 🛍️ Customer | Browse menu, customize dishes, place orders, track orders and request changes |
| 🍳 Kitchen | View incoming orders, manage preparation stages and update order status |
| 🧑‍💼 Waiter | Manage tables, view orders, serve customers and handle checkout |
| 📊 Admin / Owner | Manage staff, menu, inventory, payments, reservations, reports and settings |

### 🛒 Customer Ordering
- QR-code-based table ordering.
- Digital menu with photos, descriptions and prices.
- Dish customization, sizes, extras and special instructions.
- Shopping cart and order placement.
- Live order tracking.
- Customer feedback and order-change requests.
- Guest ordering with customer details.

### 🍳 Kitchen Management
- Kitchen Kanban-style order management.
- Real-time order updates.
- Preparation and order-status tracking.
- Shared kitchen workflow.

### 💳 Billing & Payments
- Digital billing and receipt generation.
- Cash, bank, eSewa and Khalti payment support.
- Received and pending payment tracking.
- VAT and optional service-charge configuration.
- Payment and transaction records.

### 🏪 Restaurant Administration
- Menu and category management.
- Table and QR-code management.
- Staff accounts and role-based permissions.
- Inventory management.
- Reservations and customer feedback.
- Reports and audit records.
- Restaurant settings.

### 📡 Offline-First Architecture
- Progressive Web App (PWA).
- Local data storage using IndexedDB.
- Offline order-change queue.
- Background synchronization when connectivity returns.
- Network-aware interface and sync status.

> Some sensitive operations, including payment processing and certain financial actions, require an active network connection.

---

## 🏗️ System Architecture

RMS follows a modular monorepo architecture.

```text
Smart-Restaurant-Management-System
│
├── client/                  # React frontend and PWA
│   └── src/
│       ├── components/
│       ├── context/
│       ├── lib/
│       └── pages/
│
├── server/                  # Node.js backend
│   └── src/
│       ├── db/
│       ├── middleware/
│       ├── routes/
│       ├── security/
│       ├── services/
│       └── utils/
│
├── shared/                  # Shared types and business logic
│   └── src/
│
├── package.json
├── package-lock.json
├── tsconfig.base.json
├── ARCHITECTURE.md
└── README.md
```

### Architecture Highlights

- **Frontend:** React application with responsive interfaces.
- **Backend:** Node.js and Express API.
- **Communication:** Socket.IO for real-time updates.
- **Database:** SQLite with migrations, WAL mode and foreign-key support.
- **Offline storage:** IndexedDB through Dexie.
- **Validation:** Zod.
- **Security:** Helmet, rate limiting and role-based authorization.
- **Deployment model:** PWA-enabled client and API server.

---

## 🛠️ Technology Stack

| Technology | Purpose |
|---|---|
| TypeScript | Type-safe application development |
| React 19 | Frontend interface |
| Vite | Frontend development and build |
| Tailwind CSS | UI styling |
| Node.js | Backend runtime |
| Express | REST API |
| Socket.IO | Real-time communication |
| SQLite | Application database |
| Dexie | Browser-side offline storage |
| Workbox | PWA service worker |
| Zod | Data validation |
| Vitest | Automated testing |

---

## 🚀 Getting Started

### Prerequisites

Install the following:

- [Node.js](https://nodejs.org/) — version `22.12` or later.
- npm — version `10` or later.
- [Git](https://git-scm.com/).

### 1. Clone the Repository

```bash
git clone https://github.com/stack-ved/Smart-Resturant-Management-System-.git
```

### 2. Navigate to the Project

```bash
cd Smart-Resturant-Management-System-
```

### 3. Install Dependencies

```bash
npm install
```

### 4. Configure Environment Variables

Review the provided environment template:

```text
.env.example
```

Create your local `.env` file and configure the required values.

**Important:** Never commit `.env` files, database credentials, private keys, or production secrets.

### 5. Build the Application

```bash
npm run build
```

### 6. Start the Backend

```bash
npm run dev
```

### 7. Start the Frontend

Open another terminal:

```bash
npm run dev:client
```

The development services use:

| Service | Address |
|---|---|
| Backend API | `http://localhost:4000` |
| Frontend | `http://localhost:5173` |

---

## 🧪 Testing & Code Quality

Run the available project checks:

```bash
npm run typecheck
```

Run automated tests:

```bash
npm run test
```

Build the application:

```bash
npm run build
```

The project includes tests covering authentication, ordering, kitchen operations, billing, reservations, permissions, reporting, and offline synchronization.

---

## 🔐 Security Considerations

Security is an important part of RMS.

The project includes:

- Role-based access control.
- PIN-based staff authentication.
- Password/PIN hashing utilities.
- API request validation.
- Rate limiting.
- Security headers.
- Audit logging.
- Database integrity protections.
- Offline operation restrictions for sensitive actions.

Before real-world deployment, configure production secrets, verify all staff permissions, test payment integrations and complete the production security review.

---

## 🗄️ Database & Migration

The current application uses SQLite.

PostgreSQL/Supabase migration design and Stage 2 SQL artifacts are maintained separately under:

```text
server/src/db/migrations_pg/
```

**Migration status:** The PostgreSQL migration artifacts are not equivalent to a completed production database migration. Review and approve the migration plan before executing it against a live database.

---

## 📌 Project Status

**Development and production-readiness work are ongoing.**

Completed development phases include:

- Phase 1 — Core architecture and foundation.
- Phase 2 — Business logic and financial workflows.
- Phase 3 — Customer ordering.
- Phase 4 — Kitchen and waiter workflows.
- Phase 5 — Billing and audit systems.
- Phase 6 — Reservations and feedback.
- Phase 7 — Administrative systems.
- Phase 8 — Offline-first PWA and synchronization.

The production-readiness audit identified remaining requirements before the system can be officially handed over for daily restaurant operations.

**This repository should not be considered production-ready solely because the development phases are complete.**

---

## 🛣️ Future Improvements

- Complete production deployment and infrastructure setup.
- Finish and verify PostgreSQL migration.
- Validate real payment gateway transactions.
- Complete multi-device and real-world offline testing.
- Improve operational monitoring and backups.
- Complete restaurant handover and staff training.

---

## 👨‍💻 Development

This project is organized as a TypeScript monorepo with three main packages:

- `@rms/client`
- `@rms/server`
- `@rms/shared`

For architecture and technical decisions, see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## 📄 License

No open-source license has been specified yet. All rights are reserved by the project owner unless a license is added.

---

<p align="center">

### 🍽️ Smart Restaurant Management System

**Digitizing Restaurant Operations, One Order at a Time.**

Built with ❤️ using TypeScript, React and Node.js.

[GitHub Repository](https://github.com/stack-ved/Smart-Resturant-Management-System-)

</p>
