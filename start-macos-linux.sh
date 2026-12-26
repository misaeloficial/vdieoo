#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
npm install
npm --prefix server install
npm --prefix client install
npm run dev
