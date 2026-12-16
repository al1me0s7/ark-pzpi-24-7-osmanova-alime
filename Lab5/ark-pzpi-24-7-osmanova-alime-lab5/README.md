# DoseGuard: Розгортання та кросплатформний запуск тестів (ЛР №5)

Для незалежного відтворення всіх тестових сценаріїв достатньо мати встановлений Docker Desktop (або Docker Engine із `docker compose`).

## Кросплатформний запуск усіх тестів (macOS / Linux)
```bash
# Запуск усіх лабораторних робіт (ЛР2, ЛР3, ЛР4, ЛР5 E2E)
./Lab5/ark-pzpi-24-7-osmanova-alime-lab5/run-all-tests.sh

# Або запуск окремої лабораторної роботи
./Lab5/ark-pzpi-24-7-osmanova-alime-lab5/run-all-tests.sh lab2
./Lab5/ark-pzpi-24-7-osmanova-alime-lab5/run-all-tests.sh lab3
./Lab5/ark-pzpi-24-7-osmanova-alime-lab5/run-all-tests.sh lab4
./Lab5/ark-pzpi-24-7-osmanova-alime-lab5/run-all-tests.sh lab5
```

## Запуск тестів у Windows (PowerShell)
```powershell
.\Lab5\ark-pzpi-24-7-osmanova-alime-lab5\run-all-tests.ps1
.\Lab5\ark-pzpi-24-7-osmanova-alime-lab5\run-all-tests.ps1 -Target lab5
```

## Повне розгортання серверної частини
```bash
cd Lab5/ark-pzpi-24-7-osmanova-alime-lab5
docker compose up --build
```
Після запуску API доступне за адресою `http://localhost:3000/api/v1/health`.

## Апаратна симуляція IoT-клієнта (ЛР4, Wokwi)
Конфігурація схеми ESP32 (DS3231/DS1307 RTC, HX711, геркони, LED із резисторами 220 Ом, зумер, кнопка підтвердження) міститься у `Lab4/ark-pzpi-24-7-osmanova-alime-lab4/diagram.json` та `wokwi.toml`.
