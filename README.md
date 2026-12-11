# Chatbot de ferretería

El bot de ferretería recibe mensajes por la API de Express y por Messenger de Meta. Ambos canales usan el mismo procesamiento de conversaciones, las 11 FAQ del examen y la toma de pedidos de varios productos. OpenAI interpreta el mensaje, Qdrant recupera las FAQ candidatas y MySQL mantiene el catálogo, el stock y los pedidos.

[Diseño y flujo del chatbot](docs/Diseno-y-flujo-del-chatbot.pdf) contiene el diagrama de componentes, el contrato HTTP y el recorrido de un pedido.

## Ejecutar en Windows

Necesitas Node.js 22.13 o posterior, Docker con Compose y una clave de la API de OpenAI con acceso a un modelo que admita llamadas a herramientas y salidas estructuradas. Ejecuta los comandos desde la carpeta del proyecto.

```powershell
npm ci
Copy-Item .env.example .env
notepad .env
```

Completa `OPENAI_API_KEY` en `.env`. Puedes elegir otro modelo compatible con `OPENAI_CHAT_MODEL`. Las credenciales de MySQL de ejemplo sirven para los contenedores locales.

```powershell
docker compose up -d --wait
npm run db:migrate
npm run db:seed
npm run faq:index
npm start
```

Si ya tienes MySQL y Qdrant, configura sus direcciones en `.env` y crea la base de datos que indica `MYSQL_DATABASE`. Las conexiones remotas a MySQL usan TLS con verificación de identidad. Si tu servidor usa una CA propia, indica su archivo en `MYSQL_SSL_CA_FILE`. Luego aplica la migración e indexa las FAQ con los mismos comandos.

Si ya tienes una instalación, aplica `npm run db:migrate` y reinicia la API. Para cargar los diez productos del examen, ejecuta `npm run db:seed`. La carga inicial conserva los precios y existencias de los SKU que ya están registrados.

### Evaluar en local sin credenciales externas

Desde una copia nueva del proyecto, ejecuta estos comandos en PowerShell. La configuración de ejemplo deja Messenger deshabilitado en el arranque. La prueba del webhook habilita su propia configuración simulada y solo requiere MySQL.

```powershell
npm ci
Copy-Item .env.example .env
docker compose up -d --wait mysql
npm run db:migrate
npm run db:seed
npm test
npm run test:mysql
npm run test:messenger
```

El recorrido de Messenger prueba una consulta de FAQ, un pedido con varias líneas y un error de envío simulado después de confirmar. Comprueba que el consumidor recupera la respuesta guardada y que el inventario cambia una sola vez. Si ya tienes un MySQL de prueba, configura la conexión en `.env` y empieza por las migraciones.

## Configurar Messenger de Meta

1. En Meta for Developers, abre o crea una app con Messenger y vincúlala a una página de Facebook de prueba. Obtén el **ID de la página**, el **App Secret** de la app y un **Page Access Token** de esa página con permiso `pages_messaging`. Usa una cuenta con rol de administrador, desarrollador o tester para la primera prueba. Para atender a personas sin rol, revisa los requisitos de **Advanced Access** y **App Review** de Meta. [Configurar el canal y sus permisos en Meta](https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks)
2. Completa estas variables en tu `.env`. Elige un valor aleatorio para `META_VERIFY_TOKEN`; lo escribirás también en el panel de Meta. Conserva las credenciales de MySQL, OpenAI y Qdrant que ya configuraste.

   ```dotenv
   MESSENGER_ENABLED=true
   MESSENGER_PORT=3001
   META_GRAPH_VERSION=v26.0
   META_PAGE_ID=
   META_APP_SECRET=
   META_PAGE_ACCESS_TOKEN=
   META_VERIFY_TOKEN=
   ```

3. Ejecuta `npm run db:migrate` y luego `npm start`. La API local usa el puerto `3000` y el webhook usa `3001` por defecto. Para la prueba desde internet, apunta un proxy HTTPS con certificado válido o un túnel **solo al puerto del webhook**. Si ya tienes ngrok configurado, puedes ejecutar `ngrok http 127.0.0.1:3001`. [Referencia del comando ngrok](https://ngrok.com/docs/gateway/agent/cli)
4. En **Messenger → Settings → Webhooks**, registra la **Callback URL** `https://TU-DOMINIO/webhook/messenger` y el mismo **Verify Token** de `.env`. Suscribe el objeto **Page** al campo **`messages`**. Comprueba que la app y esa suscripción estén activas también para la página vinculada. Si haces la suscripción de la página mediante `/subscribed_apps`, Meta requiere `pages_manage_metadata` además de `pages_messaging`. [Configurar el callback y suscribir la página](https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks)

### Probar el canal

- **Sin una cuenta de Meta.** Ejecuta `npm test` para probar el desafío, la firma sobre el cuerpo original, el filtrado de eventos y el formato de envío. Con MySQL levantado y migrado, ejecuta `npm run test:messenger`. La prueba usa MySQL real y simula Meta, OpenAI y Qdrant. Inserta sus propios productos y elimina sus datos de prueba al terminar.
- **Verificar el callback local.** Con Messenger habilitado, ejecuta estos comandos en PowerShell. La respuesta esperada es `12345`.

  ```powershell
  $token = [Uri]::EscapeDataString((Read-Host 'Verify Token del .env'))
  Invoke-RestMethod "http://127.0.0.1:3001/webhook/messenger?hub.mode=subscribe&hub.verify_token=$token&hub.challenge=12345"
  ```

- **Desde Messenger.** Con un usuario de prueba, envía a la página «Hola», «¿Hacen entregas?», «¿Cuántas bolsas de cemento y brochas quedan?» y «Quiero dos bolsas de cemento y una brocha». Envía el nombre, celular y dirección de prueba y, cuando aparezca el resumen, responde «Confirmo el pedido». Con el inventario inicial, el bot devuelve un pedido de **S/ 65.50** y las existencias pasan a **8 bolsas y 4 brochas**. Puedes comprobarlas en `http://127.0.0.1:3000/catalog/products`. Una confirmación repetida para ese pedido devuelve el mismo comprobante.

### Entrega y reintentos

El webhook acepta mensajes de texto de la página configurada y responde `200` en cuanto guarda el lote en MySQL. Ignora ecos, confirmaciones de lectura, entregas y mensajes que solo contienen archivos. El consumidor procesa los eventos pendientes por fecha y mantiene el contexto por página y remitente. Si llega un evento anterior al último procesado de ese remitente, se descarta.

El historial, los cambios del pedido y la respuesta pendiente se guardan en una misma transacción. La Send API entrega la respuesta al PSID del remitente dentro de la ventana de 24 horas. Un fallo transitorio de envío se reintenta desde la respuesta guardada. Si Meta aceptó la respuesta y se perdió el acuse, un mensaje podría verse dos veces en Messenger. El mismo evento conserva un solo turno y un solo efecto en el inventario. [Envío de respuestas en Messenger](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages)

Para revisar la bandeja sin consultar el contenido de los mensajes:

```sql
SELECT state, last_error, COUNT(*) AS total
FROM messenger_inbox
GROUP BY state, last_error;
```

## Probar

Abre otra terminal en la carpeta del proyecto.

```powershell
npm test
npm run test:mysql
npm run demo
npm run demo:orders
```

| Comando | Qué comprueba | Servicios necesarios |
|---|---|---|
| `npm test` | API HTTP, FAQ, historial, edición del pedido y validación de datos de entrega. | Ningún servicio externo. |
| `npm run test:mysql` | Historial, pedido de varias líneas, confirmación repetida, actualización de precio, disputa de la última unidad y reversión del descuento ante un fallo. | MySQL con las migraciones aplicadas. Usa productos y conversaciones de prueba con IDs propios, que elimina al terminar. Simula OpenAI. |
| `npm run demo` | Una conversación real con saludo, horario, seguimiento sobre domingos, entrega, pago y una consulta sin evidencia. | La API iniciada y los tres servicios configurados. |
| `npm run demo:orders` | Consulta stock, pide dos bolsas de cemento y una brocha, envía datos de prueba, confirma dos veces y verifica que el stock baja una sola vez. | La API iniciada, MySQL con los productos iniciales y una clave de OpenAI. Descuenta stock real en la base que configures. |

Para probar manualmente desde PowerShell, conserva el identificador que devuelve el primer turno.

```powershell
$url = 'http://127.0.0.1:3000/chat/messages'
$first = Invoke-RestMethod -Uri $url -Method Post -ContentType 'application/json' -Body '{"message":"Hola"}'
$question = @{ conversationId = $first.conversationId; message = '¿Cuál es el horario de atención?' } | ConvertTo-Json
Invoke-RestMethod -Uri $url -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($question))
```

### Probar un pedido manualmente

1. Envía «¿Cuántas bolsas de cemento y brochas quedan?». Conserva el `conversationId` para todos los mensajes siguientes.
2. Envía «Quiero pedir dos bolsas de cemento y una brocha». Con el catálogo inicial, el total es **S/ 65.50** y la API devuelve `order.status = awaiting_delivery`.
3. Envía los datos de prueba en uno o varios mensajes, por ejemplo «Soy Ana Pérez, mi celular es 987 654 321 y mi dirección es Av. Ejemplo 123, Lima». La API devuelve `awaiting_confirmation` con un `order.confirmationId`.
4. Envía `{"conversationId":"…","message":"Confirmo el pedido","confirmationId":"…"}`. El pedido devuelve `status = confirmed` y su ID. Repite la misma confirmación y comprueba que devuelve el mismo ID.
5. Consulta `GET /catalog/products`. Si empezaste con el stock inicial, el cemento queda en **8** y las brochas en **4**.

## Contrato HTTP

- `POST /chat/messages` recibe `message` y, para continuar una conversación, `conversationId`. Devuelve `conversationId`, `reply` y `sources`. Cada fuente contiene `id` y `question`.
- `GET /catalog/products` devuelve catálogo y disponibilidad con `sku`, `name`, `priceCents` y `stock`. La moneda es PEN.
- Los turnos del pedido añaden `order` cuando hay un resumen, falta stock o existe una confirmación. Sus estados son `awaiting_delivery`, `awaiting_confirmation`, `out_of_stock` y `confirmed`.
- Puedes confirmar en el chat con «Confirmo el pedido». En clientes HTTP, incluye el `confirmationId` del resumen que el cliente vio. Así, si el borrador cambia, la confirmación anterior no se aplica al nuevo resumen. La misma confirmación exitosa devuelve siempre el mismo pedido.
- `GET /health` comprueba que el proceso HTTP responde.
- `400` indica datos inválidos, `404` indica una conversación desconocida y `409` indica un turno concurrente. Si recibes `409`, puedes volver a enviar ese mensaje con el mismo `conversationId`. Envía los turnos de una conversación de forma secuencial.
- `503` indica un fallo consultando OpenAI o Qdrant. Una búsqueda sin evidencia válida devuelve `200` con la respuesta de contingencia.

## Estructura

```text
src/
├── app.js                     API y manejo de errores
├── bootstrap.js               Conecta los casos de uso y sus adaptadores
├── channels/messenger/        Webhook, bandeja persistente y Send API
├── modules/
│   ├── conversation/          Procesa turnos y conserva el historial
│   ├── knowledge/             Recupera y selecciona evidencia de FAQ
│   ├── catalog/               Consulta y descuenta existencias
│   └── orders/                Borradores, resumen, datos y confirmación
└── infrastructure/            Clientes HTTP y conexiones reutilizables
database/migrations/           Esquema de MySQL
database/seeds/                Catálogo inicial del examen
data/faqs.json                 Preguntas y respuestas del enunciado
scripts/                      Migración, indexación y demo
test/                         Pruebas HTTP y de persistencia
```

Cada caso de uso recibe sus dependencias desde `bootstrap.js`. Al resolver un turno, se leen los últimos ocho intercambios de MySQL. OpenAI puede solicitar hasta tres búsquedas. Cada búsqueda genera un embedding y recupera hasta tres resultados de Qdrant. OpenAI selecciona los IDs que responden a la pregunta y el backend devuelve el texto de esas FAQ. Si la evidencia es parcial, añade la contingencia. El turno se guarda completo antes de devolver la respuesta, en una transacción que comprueba la revisión de la conversación.

Para los pedidos, OpenAI identifica productos, cantidades y datos de entrega. El backend valida cantidades, exige nombre completo, celular peruano y dirección antes de preparar la confirmación, y calcula los importes en céntimos con los precios de MySQL. El borrador no reserva inventario. Al confirmar, MySQL bloquea los SKU en un orden fijo y verifica precio y disponibilidad. Si cambia el precio, el bot pide confirmar un nuevo resumen. Si falta una unidad, el pedido queda pendiente de ajuste. Cuando procede, la transacción guarda la cabecera y las líneas del pedido, descuenta el stock y registra el turno.

`npm run faq:index` puede ejecutarse de nuevo para actualizar las FAQ por ID. Si cambias el modelo de embeddings o eliminas FAQ del archivo, usa una colección nueva en `QDRANT_COLLECTION` e indexa el conjunto completo. Si ajustas `QDRANT_SCORE_THRESHOLD`, vuelve a probar las preguntas de la demo.

Ambos servidores escuchan en `127.0.0.1`. Para la prueba de Messenger, publica el puerto del webhook mediante HTTPS y usa datos de prueba.

Referencias de integración. [Llamadas a funciones de OpenAI](https://developers.openai.com/api/docs/guides/function-calling) · [Embeddings](https://developers.openai.com/api/docs/guides/embeddings) · [Colecciones en Qdrant](https://qdrant.tech/documentation/manage-data/collections/)
