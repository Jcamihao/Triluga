<div align="center">

<img src="https://img.shields.io/badge/Triluga-%F0%9F%9A%97%20Marketplace%20de%20Ve%C3%ADculos-1e293b?style=for-the-badge" alt="Triluga" />

# Classificados P2P de Veículos

### Compra, venda e aluguel entre pessoas — web e mobile

<br/>

![versão](https://img.shields.io/badge/Versão-2.10.0-84cc16?style=for-the-badge&labelColor=1e293b)

<br/>

![Angular](https://img.shields.io/badge/Angular-16-DD0031?style=flat-square&logo=angular&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-10-E0234E?style=flat-square&logo=nestjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-336791?style=flat-square&logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?style=flat-square&logo=redis&logoColor=white)
![MinIO](https://img.shields.io/badge/MinIO-S3-C72E49?style=flat-square&logo=minio&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)
![Swagger](https://img.shields.io/badge/API-Swagger-85EA2D?style=flat-square&logo=swagger&logoColor=black)

</div>

---

## ✨ Visão rápida

- 🔍 **Busca avançada** com filtros por tipo, categoria, câmbio, combustível, ano, preço e localização geográfica.
- 📸 **Galeria responsiva** com zoom, navegação por toque, carrossel de miniaturas e crop de avatar.
- 💬 **Chat em tempo real** via WebSocket entre comprador e anunciante.
- ⭐ **Avaliações e reputação** pública de anunciantes e veículos.
- 🔔 **Notificações e alertas de busca** por e-mail e push via BullMQ.
- 🏷️ **Preço por diária** com tempo mínimo de aluguel opcional e estimativa semanal/mensal (diária x 7 e x 30) com aviso de que o pagamento é combinado diretamente entre as partes.
- 💰 **Destaque pago** de anúncios via Asaas (PIX no app, ativação automática).
- 💳 **Assinaturas** para quem anuncia: conta grátis com 3 anúncios, planos Profissional e Frota por cartão recorrente via Asaas (atrás da flag `BILLING_ENABLED`, desligada por padrão).
- 🚩 **Denúncias e auditoria**: usuários denunciam anúncios, o admin resolve e as ações administrativas ficam registradas.
- 🔎 **SEO**: `sitemap.xml` gerado pelo backend com os anúncios ativos.
- 🛡️ **Conformidade LGPD** com exportação de dados e solicitações de exclusão.

---

## 🏗️ Arquitetura

| Camada | Tecnologia |
|--------|-----------|
| **Frontend** | Angular 16 standalone · SCSS · PWA · lazy loading |
| **Backend** | NestJS 10 monólito modular · Prisma ORM |
| **Banco** | PostgreSQL 16 |
| **Cache / Filas** | Redis 7 + BullMQ |
| **Storage** | MinIO (S3-compatible) |
| **Real-time** | Socket.io (WebSocket) |
| **Auth** | JWT Bearer + refresh token httpOnly cookie |
| **Infra local** | Docker Compose |
| **Deploy** | Manual na VPS (`docker compose up --build -d`) |

---

## 📁 Estrutura

```text
.
├── backend/                  NestJS API
│   ├── prisma/               Schema + migrations + seed
│   └── src/
│       ├── auth/             JWT, refresh, verificação de e-mail, reset de senha
│       ├── users/
│       ├── profiles/         Perfil, avatar e dados de contato
│       ├── vehicles/         CRUD de anúncios (aplica o limite do plano ao publicar)
│       ├── vehicle-images/   Upload de fotos
│       ├── chat/             WebSocket + mensagens
│       ├── notifications/    Push + e-mail via BullMQ
│       ├── search-alerts/    Alertas de busca
│       ├── favorites/
│       ├── reviews/
│       ├── reports/          Denúncias de anúncios
│       ├── analytics/
│       ├── admin/            Painel administrativo (visão geral, gestão, auditoria)
│       ├── audit/            Registro das ações administrativas
│       ├── asaas/            Cliente HTTP do Asaas (compartilhado por destaque e assinaturas)
│       ├── featured/         Destaque pago (Asaas/PIX)
│       ├── billing/          Assinaturas, planos, limites e webhook (Asaas)
│       ├── lookups/          CEP, geocoding e FIPE
│       ├── privacy/          LGPD
│       ├── email/            Envio de e-mails transacionais
│       ├── scheduler/        Tarefas agendadas (ex.: expiração de anúncios)
│       ├── sitemap/          sitemap.xml
│       ├── storage/          MinIO abstraction
│       ├── cache-queue/      Redis + BullMQ abstraction
│       ├── config/           Configuração por área (app, auth, asaas, billing...)
│       └── common/           Guards, filtros, decorators e utilitários
├── frontend/                 Angular PWA
│   └── src/app/
│       ├── core/             Guards, interceptors, services, models
│       ├── shared/           Componentes reutilizáveis
│       └── features/         Páginas da aplicação
├── docs/                     Documentação adicional
│   └── releases/             Notas de versão
└── docker-compose.yml
```

---

## 🗺️ Páginas e rotas

| Rota | Página | Guard |
|------|--------|-------|
| `/` | Home com busca rápida e atalhos | — |
| `/search` | Lista de veículos com filtros | — |
| `/vehicles/:slug` | Detalhe · galeria · mapa · reviews | — |
| `/compare` | Comparação lado a lado | — |
| `/chat` | Lista de conversas | — (a tela exige sessão para carregar dados) |
| `/chat/:conversationId` | Conversa individual | — (idem) |
| `/favorites` | Favoritos | `auth` |
| `/profile` | Perfil do usuário | `auth` |
| `/privacy-center` | Central LGPD | `auth` |
| `/anunciar-carro` | Painel do anunciante e wizard de anúncio (`/owner-dashboard` redireciona para cá) | `auth` + e-mail verificado |
| `/plano` | Planos e assinatura (o link só aparece com `BILLING_ENABLED=true`) | `auth` |
| `/users/:id` | Perfil público do anunciante | — |
| `/admin` | Painel administrativo | `auth` + papel ADMIN |
| `/auth/login` | Login | — |
| `/auth/register` | Cadastro | — |
| `/auth/forgot-password` · `/auth/reset-password` · `/auth/verify-email` | Recuperação de senha e confirmação de e-mail | — |
| `/privacy` · `/terms` | Política de privacidade e Termos de uso | — |

---

## 🔌 API — Endpoints

### 🔐 Auth
```
POST   /auth/register              Cadastro
POST   /auth/login                 Login
POST   /auth/refresh               Renova tokens
POST   /auth/logout                Logout
GET    /auth/me                    Usuário autenticado
POST   /auth/forgot-password       Solicita reset
POST   /auth/reset-password        Redefine senha com token
GET    /auth/verify-email          Confirma e-mail
POST   /auth/resend-verification   Reenvia confirmação
```

### 🚗 Vehicles
```
GET    /vehicles                   Lista com filtros (público)
GET    /vehicles/stats             Contagens para a home (público)
GET    /vehicles/cities            Cidades com anúncios (público)
GET    /vehicles/me                Anúncios do usuário
GET    /vehicles/:id               Detalhe (público)
GET    /vehicles/:id/similar       Anúncios semelhantes (público)
GET    /vehicles/:id/metrics       Métricas do anúncio (só o proprietário)
POST   /vehicles                   Cria anúncio (403 PLAN_LIMIT acima do limite do plano)
PATCH  /vehicles/:id               Atualiza anúncio
DELETE /vehicles/:id               Desativa anúncio
POST   /vehicles/:id/images        Upload de imagens (até 8)
DELETE /vehicles/:id/images/:imageId Remove imagem
```

### ❤️ Favorites
```
GET    /favorites/my               Lista favoritos
POST   /favorites/:vehicleId       Adiciona favorito
DELETE /favorites/:vehicleId       Remove favorito
```

### 💬 Chat
```
POST   /chats/vehicle/:vehicleId/start  Inicia conversa
GET    /chats                           Lista conversas
GET    /chats/:id/messages              Mensagens
PATCH  /chats/:id/read                  Marca como lida
POST   /chats/:id/messages              Envia mensagem
```

### ⭐ Reviews
```
POST   /reviews                    Avalia anúncio
POST   /reviews/user               Avalia anunciante
GET    /reviews/vehicle/:vehicleId Reviews de um veículo (público)

### 🚩 Reports (denúncias)
```
POST   /reports                    Denuncia um anúncio
GET    /reports/admin              [ADMIN] Lista denúncias
PATCH  /reports/admin/:id/resolve  [ADMIN] Resolve denúncia
```
```

### 🔔 Notifications & Alerts
```
GET    /notifications/my           Lista notificações
PATCH  /notifications/:id/read     Marca como lida
POST   /search-alerts              Cria alerta de busca
GET    /search-alerts/my           Lista alertas
DELETE /search-alerts/:id          Remove alerta
```

### 👤 Profiles
```
GET    /profiles/me                     Perfil do usuário
PATCH  /profiles/me                     Atualiza perfil
GET    /profiles/:userId                Perfil público (público)
POST   /profiles/me/avatar              Upload de avatar
```

### 🛡️ Privacy / LGPD
```
GET    /privacy/policy             Política pública (público)
GET    /privacy/me                 Preferências e solicitações
PATCH  /privacy/me/preferences     Atualiza preferências
GET    /privacy/me/export          Exporta dados da conta
GET    /privacy/me/requests        Lista solicitações do usuário
POST   /privacy/me/requests        Cria solicitação LGPD
```

### ⚙️ Admin
```
GET    /admin/dashboard                          Resumo administrativo
GET    /admin/overview                           Visão geral: analytics + últimos registros de auditoria
GET    /admin/users                              Lista usuários
GET    /admin/vehicles                           Lista veículos
PATCH  /admin/users/:id/block                   Bloqueia usuário
DELETE /admin/users/:id                         Exclui usuário permanentemente
PATCH  /admin/vehicles/:id/deactivate           Desativa veículo
DELETE /admin/vehicles/:id                      Exclui veículo
PATCH  /admin/vehicles/:id/feature             Configura destaque
GET    /admin/reports                           Lista denúncias
GET    /admin/reports/count                     Quantidade de denúncias abertas
PATCH  /admin/reports/:id/resolve               Resolve denúncia
GET    /admin/audit-logs                        Auditoria das ações administrativas
GET    /admin/featured-orders                   Pedidos de destaque
PATCH  /admin/featured-orders/:id/activate      Ativa um pedido de destaque manualmente
GET    /admin/privacy/requests                  Solicitações LGPD
PATCH  /admin/privacy/requests/:id              Atualiza solicitação
```

### 💰 Featured (destaque pago)
```
GET    /featured/plans                  Planos de destaque (público)
POST   /featured/orders                 Cria pedido + cobrança PIX (Asaas)
GET    /featured/orders/mine            Pedidos do usuário
DELETE /featured/orders/:id             Cancela pedido pendente
POST   /featured/webhook/asaas          Webhook do Asaas (header asaas-access-token)
```

### 💳 Billing (assinaturas)
```
GET    /billing/plans                   Planos, limites e preços (público)
GET    /billing/me                      Plano efetivo e uso do usuário
POST   /billing/checkout                Abre checkout recorrente (Asaas, 5/hora)
POST   /billing/sync                    Reconcilia com o Asaas (10/hora)
POST   /billing/cancel                  Cancela ao fim do período
POST   /billing/webhooks/asaas          Webhook do Asaas (header asaas-access-token)
GET    /billing/admin/grants            [ADMIN] Lista concessões
POST   /billing/admin/grants            [ADMIN] Concede plano por e-mail
DELETE /billing/admin/grants/:id        [ADMIN] Revoga concessão
```

### 📊 Analytics & Lookups
```
POST   /analytics/visits                Rastreia visita
POST   /analytics/vehicle-views         Rastreia visualização
GET    /analytics/vehicles/most-viewed  Mais vistos (público)
GET    /analytics/summary               Resumo (admin)
GET    /lookups/cep/:zipCode            Consulta CEP (público)
GET    /lookups/geocode                 Latitude/longitude a partir de um endereço
GET    /lookups/fipe/:type/brands                                         Marcas FIPE
GET    /lookups/fipe/:type/brands/:brandCode/models                       Modelos FIPE
GET    /lookups/fipe/:type/brands/:brandCode/models/:modelCode/years      Anos FIPE
GET    /lookups/fipe/:type/brands/:brandCode/models/:modelCode/years/:yearCode  Preço FIPE
GET    /sitemap/sitemap.xml             Sitemap (público)
GET    /                                Healthcheck
```

> Swagger completo em `http://localhost:3002/api/docs`, só com `SWAGGER_ENABLED=true` (padrão desligado: sem a variável, a rota responde 404). Em produção, mantenha desligado: a documentação não deve ficar pública.

---

## 🚀 Rodando localmente

### Opção 1 — Docker (recomendado)

```bash
cp .env.example .env
# troque os dois placeholders JWT_*_SECRET no .env (um `openssl rand -base64 48` para cada)
docker compose up --build
```

| Serviço | URL |
|---------|-----|
| **Frontend** | http://localhost:4202 |
| **Backend API** | http://localhost:3002/api/v1 |
| **Swagger** | http://localhost:3002/api/docs (exige `SWAGGER_ENABLED=true`; produção deve manter desligado) |
| **MinIO Console** | http://localhost:9005 |

> Se alguma porta já estiver em uso, ajuste no `.env` antes de subir.

### Opção 2 — Apps locais + infra em container

```bash
cp backend/.env.example backend/.env
cp .env.example .env    # o docker compose exige JWT_*_SECRET mesmo só para a infra
# troque os placeholders JWT_*_SECRET nos dois arquivos (`openssl rand -base64 48`)
npm run dev:infra       # sobe PostgreSQL, Redis, MinIO
npm run dev:backend     # NestJS em watch mode
npm --prefix frontend start
```

### Verificação do backend

```bash
npm run backend:prepare   # prisma generate + migrate
npm run backend:verify    # type-check + build + testes
```

---

## 🌱 Seed

```bash
npm run db:seed
```

Para recriar o banco do zero:

```bash
npm run db:rebuild
```

**Credenciais de desenvolvimento:**

| Papel | E-mail | Senha |
|-------|--------|-------|
| Admin | `admin@triluga.local` | `Admin123!` |
| Anunciante | `mariana@triluga.local` | `User123!` |
| Comprador | `lucas@triluga.local` | `User123!` |

---

## 🚀 Deploy

Sem CI/CD automático — o deploy é manual, na VPS:

```bash
cd <caminho-do-projeto>
git pull origin master
docker compose up --build -d --remove-orphans
docker builder prune --force   # limpa cache de build acumulado
```

Antes de subir, rode localmente `npm run build` (front e back) e `npm run lint:ci` (back).

### 💰 Destaque pago (Asaas)

1. No `.env` da VPS, defina (o `docker-compose.yml` só repassa ao backend o que está listado nele):

   | Variável | Valor |
   |----------|-------|
   | `ASAAS_API_KEY` | chave da API do Asaas (sandbox ou produção) |
   | `ASAAS_BASE_URL` | `https://api-sandbox.asaas.com/v3` (padrão) · produção: `https://api.asaas.com/v3` |
   | `ASAAS_WEBHOOK_TOKEN` | segredo inventado por você (ex.: `openssl rand -base64 32`) |
   | `ASAAS_TIMEOUT_MS` | `10000` (padrão) |

2. No painel do Asaas, cadastre o webhook em `<API>/api/v1/featured/webhook/asaas` com o **mesmo** valor de `ASAAS_WEBHOOK_TOKEN` (enviado no header `asaas-access-token`). Sem o token configurado o backend recusa todo webhook com 403.
   - Eventos a assinar no painel: `PAYMENT_RECEIVED` e `PAYMENT_CONFIRMED` (**ativam** o destaque) e, para reconciliação, `PAYMENT_REFUNDED`, `PAYMENT_REVERSED`, `PAYMENT_CHARGEBACK_*` e `PAYMENT_DELETED` (só **logados**; `PAYMENT_DELETED` de pedido não ativo é apenas informativo, pois é o eco dos nossos próprios cancelamentos).
   - Confirmar no painel do Asaas se a conta precisa ter uma chave Pix cadastrada para gerar cobranças PIX (não verificado).
3. Migrations: o container já roda `prisma migrate deploy` na subida (ver `backend/Dockerfile`); não é preciso rodar à mão. Se o banco não tiver a tabela `_prisma_migrations`, o Dockerfile cai no caminho de baseline (P3005) — leia os avisos em [v2.8.0](./docs/releases/v2.8.0.md) antes de subir.
4. Preço por diária (v2.9.0): a migration apaga `Vehicle.weeklyRate` e converte os preços (`weeklyRate ÷ 7`); **faça `pg_dump` antes** e siga o [runbook](./docs/runbooks/preco-diaria-deploy.md) (backend e frontend sobem juntos; rollback exige o dump).

---

### 💳 Assinaturas (billing)

Conta grátis: 3 anúncios ativos e publicados. Planos pagos (cartão, recorrente, via Asaas): Profissional até 10 anúncios e Frota ilimitado. Anúncio acima do limite continua no ar; o limite só bloqueia criar e republicar. Preços provisórios: Profissional R$ 29,90/mês ou R$ 299,00/ano; Frota R$ 79,90/mês ou R$ 799,00/ano.

| Variável | Padrão | Função |
|----------|--------|--------|
| `BILLING_ENABLED` | `false` | Liga cobrança e limite. Desligada: nenhum preço aparece e nenhum limite é aplicado |
| `BILLING_PRICE_PROFESSIONAL_MONTHLY` / `_YEARLY` | 29,90 / 299,00 | Sobrescreve o preço do Profissional |
| `BILLING_PRICE_FLEET_MONTHLY` / `_YEARLY` | 79,90 / 799,00 | Sobrescreve o preço da Frota |

As variáveis `ASAAS_*` são as mesmas do destaque. Registre **dois** webhooks no painel do Asaas, ambos com o mesmo `ASAAS_WEBHOOK_TOKEN`: `/featured/webhook/asaas` e `/billing/webhooks/asaas`. Não ligue `BILLING_ENABLED` antes de publicar Termos, Política de Privacidade e reembolso e de validar um checkout no sandbox. Guia completo: [runbook de assinaturas](./docs/runbooks/assinaturas-deploy.md). Detalhes: [v2.10.0](./docs/releases/v2.10.0.md).

---

## 📚 Documentação adicional

| Documento | Descrição |
|-----------|-----------|
| [Wireframes](./docs/wireframes.md) | Fluxos e telas principais |
| [Política de Privacidade](./docs/privacy-policy.md) | Texto legal LGPD |
| [Operações LGPD](./docs/lgpd-operations.md) | Procedimentos operacionais |
| [Retenção de Dados](./docs/data-retention.md) | Política de retenção |
| [QA Playbook](./docs/qa-playbook.md) | Roteiro de testes manuais |
| [Runbook de deploy das assinaturas](./docs/runbooks/assinaturas-deploy.md) | Roteiro do deploy da v2.10.0 (billing desligado na primeira subida) |
| [Runbook do preço por diária](./docs/runbooks/preco-diaria-deploy.md) | Deploy da v2.9.0 e backup antes da migration |
| [Runbook do destaque (Asaas)](./docs/runbooks/triluga-deploy-v2.8.0.md) | Deploy da v2.8.0 |
| [Relatórios de assinaturas](./docs/reports/assinaturas-e2e/README.md) | e2e, validação no sandbox do Asaas e revisão do vínculo por `checkoutSession` |
| [Relatório de carga e pentest](./docs/reports/2026-11-02-carga-pentest-triluga.md) | Resultado dos testes locais de 2026-11-02 |
| [Handoff](./docs/HANDOFF.md) | Estado atual do trabalho, pendências e decisões abertas |
| [Specs e planos](./docs/superpowers) | Specs de design e planos de implementação (destaque, preço por diária, assinaturas) |
| [iOS com Capacitor](./docs/ios-capacitor.md) | Build e teste no Xcode |

---

## 🏷️ Releases

| Versão | Destaques |
|--------|-----------|
| [v2.10.0](./docs/releases/v2.10.0.md) | Assinaturas (planos Profissional e Frota, cobrança recorrente via Asaas, limite de 3 anúncios no grátis) · flag `BILLING_ENABLED` desligada por padrão · runbook em `docs/runbooks/assinaturas-deploy.md` |
| [v2.9.0](./docs/releases/v2.9.0.md) | Preço por diária · tempo mínimo de aluguel · estimativa semanal/mensal com aviso · migration `weeklyRate` ÷ 7 (leia o [runbook](./docs/runbooks/preco-diaria-deploy.md)) |
| [v2.8.0](./docs/releases/v2.8.0.md) | Destaque via Asaas (PIX no app, ativação automática) · webhook seguro · destaques passam a expirar |
| [v2.7.0](./docs/releases/v2.7.0.md) | Remoção do KYC · geocoding real no mapa do anúncio · foto da home restaurada |
| [v2.6.0](./docs/releases/v2.6.0.md) | CI/CD · InsightFace KYC · badge contatado · taxa de resposta |
| [v2.5.0](./docs/releases/v2.5.0.md) | KYC completo · verificação de e-mail · recuperação de senha · FIPE |
| [v2.4.14](./docs/releases/v2.4.14.md) | Galeria com zoom · localização automática |
| [v2.3.12](./docs/releases/v2.3.12.md) | Galeria com edição · crop de avatar |
| [v2.3.10](./docs/releases/v2.3.10.md) | Preço semanal como referência |
| [v2.2.0](./docs/releases/v2.2.0.md) | — |
| [v2.1.0](./docs/releases/v2.1.0.md) | — |
| [v2.0.0](./docs/releases/v2.0.0.md) | — |
