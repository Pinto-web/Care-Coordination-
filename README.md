# MedCare — Context-Aware Elderly Care

| Folder | Purpose | Stack |
|---|---|---|
| `backend-v2/` | REST API, scheduler, SOS, coordinator, notifications | TypeScript, Express, Drizzle ORM, PostgreSQL |
| `apps/mobile/` | Patient / Caregiver / Doctor / Hospital Admin app | React Native, Expo Router (TypeScript) |
| `packages/care-engine/` | Deterministic risk rules R1–R10 (incl. vitals & multi-day) + medication safety engine | TypeScript |
| `ml-service/` | Alert prioritization (RandomForest `SEND / GROUP / DEFER`) + closed-loop retraining | Python, FastAPI, scikit-learn |
| `report/`, `ppt/`, `literature/` | Project report, slides, references | — |

The pre-migration MongoDB backend and Vite frontend are preserved in git under the tag `legacy-web-mongo`.

## Quick start (from repo root)
```bash
# 1. Start PostgreSQL and configure environment variables
cp .env.example backend-v2/.env   # set DATABASE_URL, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET

# 2. Build shared care-engine
(cd packages/care-engine && npm install && npm run build)

# 3. Push schema & start API (:5001)
(cd backend-v2 && npm install && npm run db:setup && npm run dev)

# 4. (Optional) Start ML service (:8000)
(cd ml-service && pip install -r requirements.txt && python3 -m uvicorn app.main:app --port 8000)

# 5. Start Expo mobile app
(cd apps/mobile && npm install --legacy-peer-deps && npx expo start)
```

## Tests & Deployment
- Backend integration suite: `cd backend-v2 && npm test`
- Care-engine unit tests: `cd packages/care-engine && npm test`
- ML service tests: `cd ml-service && pip install -r requirements.txt -r requirements-dev.txt && python3 -m pytest -q`
- Production deployment & Android EAS release guide: see [DEPLOYMENT.md](./DEPLOYMENT.md).
