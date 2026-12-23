# Tienda del club · Physical Trail Run

Web informativa con la ropa del club en stock. No cobra: al validar un pedido, el comprador recibe un correo con los datos para pagar por transferencia, y el club y el tesorero reciben el resumen.

## Cómo funciona

- **La hoja de cálculo de Google** (pestañas Productos, Pedidos, Avisos y Config) guarda prendas, tallas y stock.
- **`apps-script/Codigo.gs`** va pegado en esa hoja (Extensiones → Apps Script) y publicado como aplicación web. Da el catálogo a la web, registra pedidos y avisos y envía los correos. Este archivo está aquí solo como copia: GitHub no lo ejecuta.
- **`index.html`** es la web. Lee la hoja a través de la URL de la aplicación web.

## Conectar la web con la hoja

1. Publica el script como aplicación web (pasos en la pestaña «Instrucciones» de la hoja) y copia la URL que termina en `/exec`.
2. En `index.html`, busca `const API_URL = '';` y pega la URL entre las comillas.
3. Sin URL, la web funciona en modo boceto con prendas de ejemplo.

## Publicar en GitHub Pages

Settings → Pages → Build and deployment → «Deploy from a branch», rama `main`, carpeta `/ (root)`.
