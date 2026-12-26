# Changelog

## 1.0.0

First release: a desktop app for macOS and Windows, plus a browser version.

- Converts environment variables between 15 formats: dotenv, shell, JSON, Azure App Service and Azure CLI, AWS ECS and Lambda, Kubernetes env and ConfigMap, Docker Compose, Cloud Run, GitHub Actions, Terraform, systemd and Heroku.
- Detects the input format, and says what a target format can't keep.
- Leave keys out, mask values, or write an empty template (`.env.example`).
- Open and Save with native dialogs, drag and drop, and swap output back into input.
- Never touches the network and never stores what you paste.
