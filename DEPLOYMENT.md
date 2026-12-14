# MedCare v2 — Production Deployment & Android Release Guide

This guide covers end-to-end production deployment of **PostgreSQL**, **`backend-v2`**, **`ml-service`**, **Firebase/Expo Push Notifications**, and **Android APK / Play Store AAB** builds via EAS.

---

## 1. Deploy Backend, Database & ML Service

Choose **Option A (Render — easiest 1-click)** or **Option B (VPS / Self-Hosted Docker with automatic HTTPS)**.

### Option A — 100% Free, Zero-Credit-Card Cloud Stack (Neon + Render Free — Recommended)

No credit card is required for any step below:

1. **Create a permanent free PostgreSQL database on [Neon](https://neon.tech):**
   - Sign up with GitHub (no card required), create a project (`medcare`), and copy the pooled/direct `DATABASE_URL` (`postgresql://...?sslmode=require`).
   - *(Neon's free tier never expires, unlike Render's 30-day free Postgres.)*
2. **Push this repository to GitHub** (make sure `.env` and `google-services.json` are **not** committed — both are gitignored).
3. **Deploy on [Render](https://dashboard.render.com) (Free Tier — no card required):**
   - Sign in with GitHub → click **New → Blueprint** → select this repository.
   - Render reads `render.yaml` and provisions two **Free Web Services** (`plan: free`):
     - `medcare-ml` (FastAPI RandomForest container protected by an auto-generated `ML_API_KEY` header)
     - `medcare-api` (Public HTTPS Express API container with `/health`, auto-run `node push-schema.js`, auto-generated JWT secrets, and auto-linked `ML_SERVICE_URL` + `ML_API_KEY`)
4. **Fill in the prompted environment variables in Render:**
   - `DATABASE_URL`: paste your Neon PostgreSQL URI from step 1
   - `CORS_ORIGIN`: your web/admin origin(s) (e.g. `https://medcare.yourdomain.com`, or `https://medcare-api.onrender.com` if native mobile only)
   - `EXPO_ACCESS_TOKEN`: optional Expo Push Access Token (from Section 2 below)
   - `ADMIN_SIGNUP_CODE`: optional bootstrap fallback code (the very first `hospital_admin` signup works automatically; subsequent admins use `/api/v1/hospital/admin-invitations`)
5. **Verify health after deploy:**
   ```bash
   curl https://<your-render-service>.onrender.com/health
   # Expected: {"status":"healthy","service":"MedCare API v2","version":"2.0.0",...}
   ```
   > **Tip (Cold Starts on Render Free):** Free web services sleep after 15 minutes of inactivity (~45s first-request wake-up). For live demos, add free monitors on **cron-job.org** or **UptimeRobot** pinging **both** `GET https://<your-api>/health` and `GET https://<your-ml>/health` every 14 minutes (`/health` is exempt from rate limiting and API-key auth). Note that Render Free has an ephemeral filesystem, so retrained ML artifacts reset on redeploy/restart.

   > **Instant Local-to-HTTPS Demo Alternative (Zero Cloud Setup):** Copy `.env.example` to `.env` (filling `JWT_ACCESS_SECRET` & `JWT_REFRESH_SECRET`), run `docker compose --profile ml up -d` locally, and expose `:5001` with `cloudflared tunnel --url http://localhost:5001` (free, no account or card required, zero cold starts).

### Option B — VPS / Cloud VM (`docker-compose.prod.yml` + Automatic HTTPS)

1. Provision an Ubuntu/Debian VM (2 vCPU / 2 GB RAM minimum) with Docker & Docker Compose installed and ports `80`/`443` open.
2. Copy `.env.example` to `.env` and populate strong secrets:
   ```bash
   cp .env.example .env
   openssl rand -base64 48   # use for JWT_ACCESS_SECRET
   openssl rand -base64 48   # use for JWT_REFRESH_SECRET
   openssl rand -hex 24      # use for POSTGRES_PASSWORD (URL-safe, no '/', '+', or '=')
   ```
3. Point an `A` DNS record for `api.yourdomain.com` to your server's IP and set `DOMAIN=api.yourdomain.com` and `CORS_ORIGIN=https://yourdomain.com` in `.env`.
4. Launch all services with automatic Let's Encrypt HTTPS via Caddy:
   ```bash
   docker compose -f docker-compose.prod.yml --profile https up -d --build
   ```
5. Verify health:
   ```bash
   curl https://api.yourdomain.com/health
   ```

---

## 2. Configure Firebase FCM & Expo Push Credentials

Remote Android push notifications (including high-priority DND-bypassing **SOS** alerts) require a standalone/development build linked to Firebase Cloud Messaging (FCM v1).

1. **Create a Firebase project & Android app:**
   - Open [Firebase Console](https://console.firebase.google.com) → **Add project** → add an **Android app** with package name `com.medcare.app` (matches `apps/mobile/app.json`).
   - Download `google-services.json` and place it at `apps/mobile/google-services.json` (gitignored).
2. **Generate an FCM v1 Service Account key:**
   - In Firebase Console → **Project Settings → Service Accounts → Generate new private key** (downloads a `.json` file).
3. **Link Expo EAS & upload FCM credentials:**
   ```bash
   cd apps/mobile
   npx eas-cli login
   npx eas-cli init
   npx eas-cli credentials --platform android
   ```
   - In `eas credentials`, select **Production / Preview → Google Service Account → Upload FCM v1 service account key** and point to the JSON downloaded in step 2.
   - Confirm `expo.extra.eas.projectId` was written into `apps/mobile/app.json` by `eas init` (avoid relying on gitignored `apps/mobile/.env` for cloud builds, or register it via `eas env:create`).
   - For EAS cloud builds, upload `google-services.json` as an EAS file environment variable:
     ```bash
     npx eas-cli env:create --scope project --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --visibility secret --environment preview,production
     ```
4. **Enable Expo Push Access Token (recommended):**
   - In [expo.dev](https://expo.dev) → **Account Settings → Access Tokens**, create a token and enable **Enhanced Security for Push Notifications**.
   - Add that token as `EXPO_ACCESS_TOKEN` on your deployed `medcare-api` service.

---

## 3. Build & Release the Android App (EAS)

1. Update `EXPO_PUBLIC_API_URL` in `apps/mobile/eas.json` under `preview` and `production` to your live HTTPS URL (must end with `/api/v1`, e.g. `https://api.yourdomain.com/api/v1`).
2. **Build an installable Preview APK** (for direct sideload testing on Android devices):
   ```bash
   cd apps/mobile
   npm run build:android:apk
   ```
   Download the `.apk` from the EAS build link and install it on your test Android phones (Patient + Caregiver).
3. **Build a Production Play Store Bundle (`.aab`):**
   ```bash
   cd apps/mobile
   npm run build:android:aab
   ```
   Upload the signed `.aab` to Google Play Console (Internal Testing → Closed Testing → Production), or submit via `npx eas-cli submit --platform android`.

---

## 4. Production Smoke-Test Checklist

Run these checks once the backend is live and the preview APK is installed on two Android phones:

- [ ] `GET https://<api-host>/health` returns `200` with `"environment": "production"`.
- [ ] `POST /api/v1/risk/simulate-missed-event` returns `403` (disabled in production).
- [ ] Sign up the first **Hospital Admin**, generate a 6-character **Doctor Code**, and sign up a **Doctor**.
- [ ] Sign up a **Patient** and a **Caregiver**; link them with the patient's 6-character Care Circle code.
- [ ] Confirm `push_tokens` receives the Caregiver device's `ExponentPushToken[...]` on login.
- [ ] Lock the Caregiver's phone and trigger **SOS** from the Patient phone → verify the max-priority `sos` channel notification + vibration fires immediately, persists until acknowledged, and resolves only when tapped by a caregiver/doctor.
- [ ] Test offline mode on the Patient phone: confirm a medication dose in Airplane Mode, turn Wi-Fi back on, and verify the queued action syncs once without duplicating (`X-Client-Uuid`).
- [ ] Log out on the device and confirm the previous refresh token returns `401` on `POST /api/v1/auth/refresh`.
