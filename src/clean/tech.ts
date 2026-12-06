// Public names an insight may hold (LLD 4e "Private names"): technologies, tools, standards and their acronyms. A name of
// several words gives each of its words. Compared in lower case. Device only: the server has no such list. A name is added
// here only when it is public; never a product or project of one person's employer.
const NAMES = `
Python JavaScript TypeScript Java Kotlin Swift Objective-C Go Golang Rust Ruby PHP Perl Scala Clojure Elixir Erlang Haskell
OCaml Lua Dart Julia MATLAB Fortran COBOL Groovy Bash Zsh PowerShell Shell Solidity Zig Nim Crystal Elm Lisp Scheme Prolog
Assembly WebAssembly Wasm C C++ C# F# R VB.NET Visual Basic Delphi Pascal Ada Verilog VHDL Apex ABAP
HTML HTML5 CSS CSS3 Sass SCSS Less Stylus Tailwind Bootstrap Material MUI Chakra Radix Shadcn Bulma Foundation
React Preact Vue Nuxt Angular AngularJS Svelte SvelteKit Solid SolidJS Qwik Astro Next.js Next Remix Gatsby Ember Backbone
Alpine jQuery Redux Zustand MobX Recoil Jotai Pinia Vuex RxJS TanStack Query Router SWR Apollo Relay Storybook Lit Stencil
Node.js Node Deno Bun Express Koa Fastify NestJS Hapi Hono Django Flask FastAPI Starlette Tornado Pyramid Celery Pydantic
SQLAlchemy Alembic Rails Sinatra Sidekiq Laravel Symfony CodeIgniter Spring Boot Quarkus Micronaut Hibernate Jakarta Struts
ASP.NET .NET Blazor Entity Framework Gin Echo Fiber Actix Axum Rocket Tokio Phoenix Ecto Play Akka Vert.x Ktor
Android iOS iPadOS macOS watchOS tvOS Windows Linux Ubuntu Debian Fedora CentOS RHEL Alpine Arch Unix BSD FreeBSD ChromeOS
Flutter React Native Expo Ionic Cordova Capacitor Xamarin MAUI SwiftUI UIKit Jetpack Compose Xcode Gradle Maven Ant CocoaPods
PostgreSQL Postgres MySQL MariaDB SQLite Oracle SQL Server MSSQL MongoDB Atlas Redis Valkey Memcached Cassandra ScyllaDB
DynamoDB Couchbase CouchDB Neo4j ArangoDB InfluxDB TimescaleDB ClickHouse DuckDB Snowflake BigQuery Redshift Databricks
Elasticsearch OpenSearch Solr Lucene Meilisearch Typesense Algolia Pinecone Weaviate Milvus Qdrant Chroma pgvector FAISS
Supabase Firebase Firestore PlanetScale Neon CockroachDB TiDB Vitess Spanner Bigtable Cosmos Aurora RDS Prisma Drizzle
TypeORM Sequelize Knex Mongoose Dapper jOOQ MyBatis Flyway Liquibase
Kafka RabbitMQ ActiveMQ NATS Pulsar Kinesis SQS SNS EventBridge Pub/Sub ZeroMQ MQTT Temporal Airflow Dagster Prefect Luigi
Spark Hadoop Hive Flink Beam Storm Presto Trino dbt Fivetran Airbyte Debezium Iceberg Delta Lake Parquet Avro Arrow ORC
AWS Amazon Web Services EC2 S3 Lambda ECS EKS Fargate CloudFront CloudWatch CloudFormation CloudTrail IAM VPC Route 53 Cognito
Step Functions API Gateway AppSync Amplify Bedrock SageMaker Glue Athena EMR ElastiCache KMS Secrets Manager SES Lightsail
Azure Microsoft Entra Active Directory AKS DevOps Google Cloud GCP GKE Compute Engine Run App Vertex Anthos Workspace
DigitalOcean Linode Heroku Vercel Netlify Render Railway Fly.io Cloudflare Workers Pages Fastly Akamai Hetzner OVH
Docker Podman Kubernetes K8s Helm Kustomize Istio Linkerd Envoy Consul Nomad Vault Terraform OpenTofu Pulumi Ansible Chef
Puppet Salt Packer Vagrant Nginx Apache Tomcat Jetty Caddy Traefik HAProxy Kong Gunicorn Uvicorn Puma Unicorn PM2 Systemd
Git GitHub GitLab Bitbucket Gitea Subversion SVN Mercurial Actions Jenkins CircleCI Travis TeamCity Bamboo Buildkite Argo CD
ArgoCD Flux Spinnaker Tekton Drone Dependabot Renovate SonarQube Snyk Trivy CodeQL Semgrep Gitleaks Lefthook Husky
Prometheus Grafana Loki Tempo Jaeger Zipkin OpenTelemetry Datadog New Relic Sentry Splunk Kibana Logstash Fluentd Fluent Bit
PagerDuty Opsgenie Honeycomb Dynatrace Nagios Zabbix
Jest Vitest Mocha Chai Jasmine Karma Cypress Playwright Puppeteer Selenium WebdriverIO Testing Library Enzyme Pytest Unittest
Hypothesis Tox Nox JUnit TestNG Mockito Spock RSpec Minitest Capybara PHPUnit Pest NUnit xUnit Cucumber Gherkin Postman
Insomnia k6 JMeter Gatling Locust Pact WireMock Testcontainers Detox Appium Espresso XCTest Stryker
Webpack Vite Rollup Parcel esbuild SWC Babel Turbopack Turborepo Nx Lerna Bazel Buck Make CMake Ninja Meson npm pnpm Yarn
pip Poetry uv Conda Pipenv Cargo Bundler Composer NuGet Homebrew ESLint Prettier Biome Stylelint Ruff Black Flake8 Pylint
Mypy Pyright RuboCop Checkstyle SpotBugs Clippy Rustfmt Gofmt
REST RESTful GraphQL gRPC SOAP websocket websockets WebRTC HTTP HTTPS HTTP/2 HTTP/3 TCP UDP IP DNS TLS SSL SSH FTP SFTP SMTP
IMAP OAuth OAuth2 OIDC OpenID Connect SAML SSO JWT JWKS PKCE LDAP Kerberos MFA TOTP WebAuthn Passkeys CORS CSRF XSS CSP HSTS
JSON YAML TOML XML CSV TSV Markdown Protobuf Protocol Buffers Thrift MessagePack OpenAPI Swagger AsyncAPI JSON-LD RSS
TensorFlow PyTorch Keras JAX scikit-learn Scikit XGBoost LightGBM CatBoost NumPy Pandas Polars SciPy Matplotlib Seaborn Plotly
Jupyter Colab Hugging Face Transformers LangChain LangGraph LlamaIndex OpenAI Anthropic Claude Code ChatGPT GPT Gemini Copilot
Cursor Codex Windsurf Antigravity Aider Cline Ollama Llama Mistral Cohere MLflow Kubeflow Ray Dask ONNX CUDA OpenCV spaCy NLTK
Whisper Stable Diffusion MCP Model Context Protocol RAG LLM LLMs NLP OCR
Stripe PayPal Razorpay Adyen Braintree Twilio SendGrid Mailgun Postmark Slack Discord Teams Zoom Jira Confluence Notion Linear
Trello Asana Figma Sketch Canva Miro Salesforce HubSpot Zendesk Intercom Segment Amplitude Mixpanel PostHog Auth0 Okta Clerk
Keycloak Shopify WordPress Drupal Contentful Sanity Strapi Webflow Airtable Zapier Composio
Chrome Chromium Firefox Safari Edge Opera WebKit Blink V8 VS Visual Studio IntelliJ IDEA PyCharm WebStorm Eclipse Vim Neovim
Emacs Sublime Atom Tmux iTerm Unity Unreal Godot Blender OpenGL Vulkan Metal DirectX Electron Tauri Qt GTK WPF WinForms
Raspberry Pi Arduino ESP32 ARM x86 RISC-V Intel AMD NVIDIA Apple Silicon Bluetooth Wi-Fi NFC Zigbee LoRa CAN Modbus
Ethereum Bitcoin Solana Hardhat Foundry Web3 IPFS
Agile Scrum Kanban DevOps GitOps DevSecOps MLOps FinOps SRE TDD BDD DDD CQRS SOLID OOP MVC MVVM MVP SPA SSR SSG PWA CSR ISR
Unicode UTF-8 ASCII Base64 SHA-256 SHA MD5 AES RSA ECDSA Ed25519 HMAC PGP GPG POSIX ANSI ISO IEEE RFC W3C WCAG ARIA OWASP
GDPR HIPAA SOC PCI DSS CCPA NIST CVE
English Hindi Spanish French German Japanese Chinese Korean Arabic Portuguese Latin
`;

// Acronyms and short capitalised terms of everyday engineering talk.
const ACRONYMS = `
API APIs SDK SDKs CLI GUI UI UX IDE CI CD QA QC PR PRs MR RFC ADR HLD LLD PRD TRD SLA SLO SLI KPI OKR ETA MVP POC PoC RCA
SQL NoSQL ORM ACID CRUD ETL ELT OLTP OLAP CDC DB DBA CDN DNS VPN VPC NAT LAN WAN ACL RBAC ABAC PII PHI KYC AML
CPU GPU RAM SSD HDD IO I/O OS VM VMs JVM GC JIT AOT TTL TTFB FCP LCP CLS INP SEO URL URLs URI UUID ULID ID IDs
AI ML DL RL CV TTS STT GenAI B2B B2C SaaS PaaS IaaS FaaS IoT AR VR XR ERP CRM CMS LMS HR IT
UTC GMT IST PST EST AM PM OK FAQ TODO README WIP N/A E2E P0 P1 P2 P50 P90 P95 P99 A/B DRY KISS YAGNI FIFO LIFO LRU
PDF PNG JPEG JPG GIF SVG WebP MP3 MP4 ZIP TAR GZIP DOM BOM AST CSRF DDoS DoS MITM RCE SSRF XXE IDOR SAST DAST SBOM
`;

const lower = (list: string): string[] => list.split(/\s+/).filter((w) => w !== "").map((w) => w.toLowerCase());

/** Every word of every public name, in lower case. */
export const TECH: ReadonlySet<string> = new Set([...lower(NAMES), ...lower(ACRONYMS)]);
