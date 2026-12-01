# Whaid Blog API

API REST para leer publicaciones públicas y publicar artículos con autenticación de Firebase, usando Express sobre Cloud Functions v2.

## Rutas

La función HTTP exportada se llama `api`. En producción, Cloud Functions usa el nombre de la función como prefijo de URL y Express recibe la ruta sin ese prefijo. Por eso, las rutas públicas finales son:

- `GET /api/health`: verifica que el servicio esté activo.
- `GET /api/blog/posts`: lista posts publicados, ordenados por `published_at` descendente. No incluye el campo `content`.
- `GET /api/blog/posts/:slug`: devuelve el detalle de un post publicado por `slug`, incluyendo `content`.
- `POST /api/blog/posts`: crea y publica un artículo; requiere un ID token de Firebase Auth con `blogPublisher: true`.
- `POST /api/demo`: valida y procesa una solicitud del formulario de demo.

## Formulario de demo: configuración

El endpoint se ejecuta en Firebase Functions porque esta aplicación ya despliega su API allí y Firestore ofrece un contador transaccional compartido entre instancias. El frontend no contiene claves de Resend ni secretos de Turnstile.

1. En Cloudflare Turnstile, crea un widget **Managed**, registra cada dominio de producción permitido y copia la site key pública y la secret key. Configura también `TURNSTILE_ALLOWED_HOSTNAMES` para que Siteverify rechace tokens emitidos para otros hosts.
2. En Resend, añade y verifica mediante DNS un dominio o subdominio de Whaid. Usa una dirección de ese dominio en `DEMO_FORM_FROM_EMAIL`; la dirección del visitante se configura automáticamente como `reply_to`.
3. Configura `NEXT_PUBLIC_TURNSTILE_SITE_KEY` y `NEXT_PUBLIC_DEMO_FORM_API_URL` en el despliegue de Next.js. Define `DEMO_FORM_FROM_EMAIL`, `TURNSTILE_ALLOWED_HOSTNAMES`, `DEMO_ALLOWED_ORIGINS`, `DEMO_RATE_LIMIT_MAX` y `DEMO_RATE_LIMIT_WINDOW_MINUTES` en el entorno de Functions.
4. Guarda los secretos con Firebase CLI, sin escribirlos en archivos versionados:

```bash
firebase functions:secrets:set RESEND_API_KEY
firebase functions:secrets:set DEMO_FORM_TO_EMAIL
firebase functions:secrets:set TURNSTILE_SECRET_KEY
firebase functions:secrets:set DEMO_RATE_LIMIT_SECRET
```

`DEMO_FORM_TO_EMAIL` debe contener el Gmail receptor. No se necesita contraseña de Gmail, credencial SMTP ni contraseña de aplicación.

### Pruebas seguras

En desarrollo utiliza las [claves de prueba oficiales de Turnstile](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) y un destinatario de prueba controlado. Ejecuta `npm test`, levanta los emuladores y envía un `POST` contra `/api/demo`; nunca pegues secretos en comandos que queden en el historial. Para la prueba final, configura los secretos mediante Firebase CLI, despliega, completa el formulario desde un dominio permitido y confirma el mensaje en Gmail y el `replyTo`. Revisa solo el estado y los metadatos del log: el backend no registra el contenido enviado.

### Acciones externas pendientes

- Crear el widget Turnstile y autorizar producción, preview y localhost según corresponda.
- Verificar por DNS el dominio remitente en Resend.
- Establecer el Gmail receptor en el secreto `DEMO_FORM_TO_EMAIL`.
- Generar un valor aleatorio de al menos 32 bytes para `DEMO_RATE_LIMIT_SECRET`.
- Desplegar índices de Firestore para activar TTL sobre `demo_form_rate_limits.expiresAt` y desplegar Functions.
- Realizar un envío real final y confirmar recepción y respuesta al visitante sin revelar secretos.

Los valores y comentarios de referencia están en `../../.env.example`; nunca se deben copiar valores reales al repositorio.

Internamente, Express también acepta los aliases `/api/health`, `/api/blog/posts` y `/api/blog/posts/:slug` para facilitar pruebas locales cuando el emulador conserva el nombre de la función en el path.

## Estructura de documentos

Los documentos viven en `blog_posts`. Pueden crearse con el endpoint de publicación descrito a continuación o desde Firestore. Estructura base:

```json
{
  "title": "Mi primer post",
  "slug": "mi-primer-post",
  "excerpt": "Resumen corto para cards/listado.",
  "content": "Contenido completo del post.",
  "cover_image_url": null,
  "author": "Whaid",
  "tags": ["ai", "productividad"],
  "status": "published",
  "published_at": "Firestore Timestamp o null",
  "created_at": "Firestore Timestamp",
  "updated_at": "Firestore Timestamp"
}
```

Solo los documentos con `status` igual a `published` se devuelven desde la API.

## Publicar desde cURL o Postman

### 1. Habilitar un editor (una sola vez)

Utiliza Firebase Authentication **en el mismo proyecto** de Functions. Crea una cuenta para el editor y habilita su proveedor de acceso. El ejemplo de Postman utiliza Email/Password; si ya utilizas otro proveedor, puedes enviar su ID token de Firebase a la misma ruta.

Desde `backend_saas/functions`, con credenciales administrativas de confianza (Application Default Credentials o `GOOGLE_APPLICATION_CREDENTIALS` apuntando a un archivo fuera del repositorio), asigna el permiso al UID que figura en Authentication:

```bash
BLOG_PROJECT_ID=whaid-public-site-dd23f BLOG_EDITOR_UID=UID_DEL_EDITOR node --input-type=module <<'JS'
import {initializeApp, applicationDefault} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
initializeApp({credential: applicationDefault(), projectId: process.env.BLOG_PROJECT_ID});
const auth = getAuth();
const user = await auth.getUser(process.env.BLOG_EDITOR_UID);
await auth.setCustomUserClaims(user.uid, {...user.customClaims, blogPublisher: true});
JS
```

Este comando cambia permisos reales; ejecútalo solo para la cuenta que debe publicar. No basta con crear una cuenta ni conocer la API key. La ruta verifica el ID token con `verifyIdToken(token, true)`, comprueba revocación/usuario deshabilitado y exige el claim booleano `blogPublisher: true`. Después de asignarlo, inicia sesión otra vez para recibir un token nuevo. No envíes un custom token ni un access token de Google en su lugar.

Para retirar el permiso, conserva los otros claims, elimina `blogPublisher` mediante Admin SDK y ejecuta `revokeRefreshTokens(uid)`; así los tokens anteriores también serán rechazados. [Claims de Firebase](https://firebase.google.com/docs/auth/admin/custom-claims) y [revocación de sesiones](https://firebase.google.com/docs/auth/admin/manage-sessions).

### Obtener tokens con la sesión administrativa de Firebase CLI

Para este flujo administrativo no necesitas habilitar Email/Password ni Google como proveedores de la aplicación. La sesión de `firebase login` permite al Admin SDK firmar un **custom token**, que se intercambia por el **ID token** aceptado por el POST. El custom token nunca se envía al endpoint del blog.

La identidad dedicada es `blog-publisher-carlos-talero` y debe existir en Authentication con `blogPublisher: true`. No tiene contraseña. El permiso editorial permanece en la cuenta; el ID token caduca y se genera de nuevo para cada sesión. Deshabilitar la cuenta o revocar sus sesiones bloquea sus tokens en la API.

Desde `backend_saas/functions`, con Node 22 y Firebase CLI instalado/iniciado como un administrador del proyecto:

```bash
npm run --silent blog:token
```

El comando imprime **solo el ID token en stdout**; los mensajes operativos van a stderr. En macOS puedes copiarlo para Postman sin guardarlo en un archivo:

```bash
npm run --silent blog:token | pbcopy
```

En Postman usa Authorization → Bearer Token. Si usas la colección incluida, omite la solicitud de login Email/Password y pega el token en la variable `idToken`; luego ejecuta las solicitudes de publicación/consulta. Para cURL puedes capturarlo como variable local:

```bash
FIREBASE_ID_TOKEN="$(npm run --silent blog:token)"
```

Después usa el ejemplo de publicación con tu JSON. Evita compartir la salida o guardarla en archivos versionados.

El helper usa la sesión principal guardada por Firebase CLI, consulta la identidad editora y agrega temporalmente `roles/iam.serviceAccountTokenCreator` a ese administrador **solo en la cuenta de servicio de Firebase**. Lo retira en `finally` antes de imprimir el token; preserva cualquier asignación preexistente. Requiere permisos administrativos para leer/escribir esa política IAM. La propagación puede tardar varios minutos. No inicializa Authentication, no crea usuarios ni modifica claims durante usos posteriores. No cambia código desplegado.

La integración lee la configuración local y el cliente OAuth de Firebase CLI, que pueden variar entre versiones. `FIREBASE_CLI_PATH` permite indicar otra instalación. Un error de firma o retirada del permiso termina el comando con error, sin imprimir el token. SIGINT/SIGTERM solicitan una salida ordenada para retirar el permiso; una terminación forzada del proceso no permite ejecutar la limpieza.

### 2. Obtener el token en Postman

Importa `examples/blog-publishing.postman_collection.json`. Configura `firebaseApiKey`, `email` y `password` como valores locales privados o mediante Postman Vault. Ejecuta **1. Iniciar sesión**: llama a `accounts:signInWithPassword` y guarda el `idToken` en la colección. El token expira según `expiresIn` (habitualmente 3600 segundos); vuelve a iniciar sesión cuando expire. No compartas ni exportes credenciales ni tokens. [API REST de Firebase Auth](https://firebase.google.com/docs/reference/rest/auth).

Configura `baseUrl` según el entorno:

- Emulador: `http://127.0.0.1:5001/whaid-public-site-dd23f/us-central1/api`
- Producción, **después de desplegar**: `https://us-central1-whaid-public-site-dd23f.cloudfunctions.net/api`

El ejemplo de login utiliza Firebase Auth real; las pruebas locales de Functions/Firestore pueden usar ese token contra el mismo proyecto. No definas `FIREBASE_AUTH_EMULATOR_HOST` en producción. La colección comienza apuntando a Functions local para que importar el archivo no publique en producción por accidente.

### 3. Publicar

En Postman ejecuta **2. Publicar artículo** con el JSON deseado y luego **3. Consultar artículo** (ajusta el slug si lo cambiaste). También puedes guardar el token como variable privada `FIREBASE_ID_TOKEN` y ejecutar, desde `backend_saas/functions`:

```bash
BLOG_API_BASE_URL=http://127.0.0.1:5001/whaid-public-site-dd23f/us-central1/api
curl --fail-with-body -X POST "$BLOG_API_BASE_URL/blog/posts" \
  -H "Authorization: Bearer $FIREBASE_ID_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @examples/blog-post.json
```

Responde `201 {"ok":true,"post":{...}}`. Se guarda en `blog_posts/{slug}` con `status: "published"` y queda disponible en los GET públicos y `/blog/{slug}` del sitio. El frontend consulta sin caché. Solo crea artículos: un slug repetido responde `409`, nunca actualiza ni sobrescribe. La transacción comprueba tanto IDs reservados como slugs de documentos antiguos con IDs arbitrarios. No ofrece edición, eliminación ni programación de publicaciones.

| Campo | Reglas |
| --- | --- |
| `title`, `slug`, `excerpt`, `content`, `author` | Obligatorios. Máximos: 200, 160, 1000, 180000 y 200 caracteres respectivamente. |
| `slug` | Minúsculas ASCII, números y guiones entre palabras; debe ser único, también entre documentos antiguos/borradores. |
| `content` | Markdown sin transformación; conserva espacios y saltos de línea. |
| `cover_image_url`, `avatar_author` | Opcionales, `null` o URL HTTP(S)/`gs://`, máximo 2048 caracteres. |
| `role_author`, `keyshot` | Texto opcional o `null`, máximo 200 y 2000 caracteres. |
| `video_url` | Opcional, `null` o URL HTTP(S), máximo 2048 caracteres. |
| `tags` | Array opcional, hasta 30 strings no vacíos de máximo 80 caracteres. |
| `images` | Array opcional, hasta 30 URLs HTTP(S)/`gs://` de máximo 2048 caracteres. |
| `published_at` | Opcional, fecha UTC ISO 8601: `2026-12-01T15:00:00Z` o con tres milisegundos. Se convierte a Timestamp. Por defecto usa la hora del servidor. |
| `status` | Puede omitirse o ser `"published"`. La publicación es inmediata incluso si se envía una fecha futura. |

El cuerpo debe ser JSON y no superar **256 KB**. Los campos desconocidos se rechazan. `created_at`, `updated_at` y `created_by` los asigna el servidor; no se aceptan desde el cliente. Las reglas de Firestore continúan bloqueando escrituras directas; Functions escribe mediante Admin SDK.

| HTTP | Significado |
| --- | --- |
| `201` | Artículo publicado. |
| `400` | Campos inválidos (`INVALID_POST`), JSON mal formado o cuerpo demasiado grande (`INVALID_REQUEST`). |
| `401` | Falta token o es inválido, expirado, revocado o de una cuenta deshabilitada. |
| `403` | Token válido sin permiso `blogPublisher`. |
| `409` | Slug o ID ya ocupado (`SLUG_EXISTS`). |
| `415` | Falta `Content-Type: application/json`. |
| `503` | No se pudo verificar la autenticación por un problema del servicio/configuración. |
| `500` | Fallo interno al guardar el artículo. |

No hace falta añadir un secreto compartido ni modificar las reglas de Firestore. El endpoint no crea usuarios ni asigna permisos: esos pasos administrativos se realizan aparte. El helper de tokens presupone que la identidad editora y Authentication ya están configurados. Desplegar Functions sigue siendo una acción separada de obtener un token.

## Verificación automatizada

Usa Node 22, como en Functions. Desde `backend_saas/functions`, `npm test` ejecuta las pruebas unitarias/de rutas y `npm run lint` revisa el código.

La prueba de integración comprueba creación concurrente, lectura pública, timestamps y conflictos con documentos antiguos. Requiere Java y Firebase CLI; desde `backend_saas`:

```bash
firebase emulators:exec --only firestore --project demo-whaid-blog 'npm --prefix functions run test:blog:integration'
```

Utiliza exclusivamente un proyecto ficticio `demo-*` y el emulador. La prueba se niega a ejecutar escrituras sin ambos requisitos y limpia sus documentos al terminar. No verifica un login ni un despliegue real.

## Probar localmente

Desde la carpeta `backend_saas`, ejecuta:

```bash
firebase emulators:start --only functions,firestore
```

También puedes ejecutar desde `backend_saas/functions`:

```bash
npm run serve
```

## URLs de ejemplo

Producción:

```bash
curl -i https://us-central1-whaid-public-site-dd23f.cloudfunctions.net/api/health
curl -i https://us-central1-whaid-public-site-dd23f.cloudfunctions.net/api/blog/posts
curl -i https://us-central1-whaid-public-site-dd23f.cloudfunctions.net/api/blog/posts/mi-primer-post
```

Emulador local:

```bash
curl -i http://127.0.0.1:5001/<PROJECT_ID>/us-central1/api/health
curl -i http://127.0.0.1:5001/<PROJECT_ID>/us-central1/api/blog/posts
curl -i http://127.0.0.1:5001/<PROJECT_ID>/us-central1/api/blog/posts/mi-primer-post
```

Si tu versión del emulador conserva el nombre de la función en el path de Express, también están disponibles estos aliases:

- `/api/health`
- `/api/blog/posts`
- `/api/blog/posts/mi-primer-post`
