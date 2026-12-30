# Reporte Ejecutivo de Auditoría (`v0`) — Producto y Negocio

> **Audiencia:** Product Leadership (VP Product, Head of E-commerce, PMs), Growth / SEO y Stakeholders de Negocio.  
> **Propósito:** Reportar de forma objetiva qué está pasando hoy en la tienda en producción (`v0`), qué riesgos tiene para conversión, confianza del cliente, adquisición y cumplimiento legal, y qué partes operan sin incidentes. *Este documento es exclusivamente diagnóstico; las opciones de inversión y negociación de roadmap se definen en una instancia separada.*

- **Periodo observado:** `2026-12-23` → `2026-12-28` (~5 días continuos en producción)
- **Base de evidencia:** **648 recorridos completos de compra simulados** (desktop y mobile bajo red 4G), **18,790 llamadas de catálogo/compra** y telemetría de producción congelada en [`snapshot.json`](./snapshot.json).
- **Documentos complementarios de esta auditoría:**
  - Vista de Liderazgo de Ingeniería (riesgo operativo, puntos ciegos y arquitectura): [`engineering-leadership-brief.md`](./engineering-leadership-brief.md)
  - Evidencia técnica completa (métricas, trazas, código y WCAG): [`audit-report.md`](./audit-report.md)

---

## 1. Síntesis en 60 segundos

La tienda actual (`v0`) permite completar compras en **desktop (100% de éxito en 412 recorridos)** y corre sobre infraestructura con amplio margen. Sin embargo, la auditoría detectó **4 hallazgos de alto impacto directo en la experiencia de compra y en el negocio**:

1. **Canal mobile completamente bloqueado en ficha de producto (`0%` de compras completadas):** en teléfonos (`390px`), la barra superior fija tapa las opciones de peso del café (`500g`) e impide completar la compra en el **100% de los intentos (0 de 118)**. Además, un fallo en la medición actual estaba ocultando el tráfico mobile como si fuera desktop.
2. **Errores visibles y pérdida de confianza en momentos críticos de compra:**
   - En Checkout existe una **diferencia de `$6.95` en el envío gratis** entre lo que la pantalla estima y lo que el sistema cobra finalmente cuando se combinan descuentos con el umbral de `$50`.
   - Ingresar un código promocional heredado (`VIPLEGACY`) dispara un **error interno del servidor (`94` ocurrencias)** en lugar de un mensaje amigable de cupón expirado.
   - Escribir ciertos caracteres en el buscador (ej. `"roast [light"`) **rompe por completo la página** (`94` fallos registrados), y tipear rápido devuelve resultados desactualizados de letras anteriores.
3. **Velocidad y estabilidad visual muy por debajo de los estándares de Google (impacto en SEO, Paid y abandono):** la portada tarda **5.6 segundos** en mostrar su imagen principal (más del doble del estándar saludable de `2.5s`), la página de producto **2.8 segundos**, y los resultados de búsqueda saltan bruscamente en pantalla (`CLS 0.66`, seis veces por encima del máximo recomendado de `0.10`).
4. **Incumplimiento generalizado de accesibilidad (WCAG 2.2 AA):** la tienda no puede utilizarse de punta a punta con teclado ni lector de pantalla y **11 de 12 estilos de texto secundario** no cumplen el contraste mínimo legible, generando barreras reales para usuarios y exposición de cumplimiento (ADA / EAA).

---

## 2. Mapa de Hallazgos por Impacto de Negocio

| Palanca de negocio | Hallazgo verificado en `v0` | Severidad | Qué experimenta el cliente hoy |
| --- | --- | :---: | --- |
| **Conversión Mobile** | **0.0% de éxito** (`0/118`) en compras mobile (`390px`) | 🔴 Crítica | Navega hasta el producto, intenta elegir el peso (`500g`) y el botón queda bloqueado por la cabecera fija. No puede avanzar al carrito ni al pago. |
| **Confianza y Soporte (Checkout / Promos)** | Drift de **`$6.95`** en envío gratis + **`94` errores internos** en promo `VIPLEGACY` | 🔴 Crítica | El resumen de Checkout promete envío gratis antes de aplicar el cupón, pero al confirmar la orden cobra `$6.95`. Si prueba un cupón antiguo, recibe un error técnico sin explicación clara. |
| **Descubrimiento y Búsqueda** | **`94` crashes de página** + **`4,405` búsquedas superpuestas** + **`188` búsquedas sin resultados** | 🔴 Alta | Al tipear rápido, los resultados cambian de golpe por una búsqueda anterior; si ingresa caracteres especiales, la pantalla se cae; buscar por notas de cata, tipo de tueste o con errores de tipeo devuelve 0 productos. |
| **Adquisición (SEO / Paid) y Retención** | Home tarda **5.6 s** (estándar `≤ 2.5 s`), PDP **2.8 s**, saltos visuales en Search (**`0.66`** vs `≤ 0.10`), filtros lentos (**`248–296 ms`**) | 🔴 Alta | Sensación de tienda pesada (descarga **6.5 MB** por recorrido), banners que empujan el contenido cuando el usuario ya está leyendo y demoras perceptibles al filtrar el catálogo. Penaliza posicionamiento orgánico y costo de adquisición. |
| **Accesibilidad y Cumplimiento Legal** | **8 áreas críticas** rotas en WCAG 2.2 AA; **11 de 12** colores secundarios sin contraste mínimo | 🔴 Alta | Usuarios con teclado o lector de pantalla no pueden abrir/cerrar el carrito, elegir variantes ni identificar los campos del formulario de pago. Riesgo directo de accesibilidad/compliance. |

---

## 3. Detalle de los 4 Hallazgos Principales (en términos de experiencia de cliente)

### 3.1 Bloqueo total de compra en Mobile (y ceguera de medición)
- En el **100% de las pruebas mobile (`118/118`)**, el recorrido de compra se detiene antes de agregar al carrito porque el menú superior no se adapta a pantallas angostas (`390px`), desborda horizontalmente y bloquea la interacción sobre el selector de variantes.
- **Dato clave para liderazgo:** la telemetría de usuarios reales de la tienda registró **0 visitas clasificadas como mobile** en todo el periodo. El mismo desborde del menú hace que el navegador reporte un ancho de pantalla mayor al real, por lo que **los tableros de experiencia de usuario clasificaban las visitas mobile como si fueran desktop**. Sin pruebas automatizadas sobre viewport mobile, esta caída total del canal habría pasado inadvertida.

### 3.2 Fugas de confianza en Precio, Promociones y Búsqueda
- **Diferencia en el precio final del Checkout:** las reglas de suscripción (`-15%`), descuento por 3+ bolsas (`-10%`), cupones y envío gratis (`$50+`) se calculan en tres lugares distintos del sitio. En Checkout, el cálculo visual verifica el mínimo de `$50` *antes* de descontar el cupón, mientras que el cobro real lo verifica *después* del descuento. En carritos cerca del umbral, el cliente ve "Envío Gratis" y termina pagando `$6.95` más al confirmar.
- **Promociones heredadas sin manejo elegante:** `94` intentos con el código antiguo `VIPLEGACY` terminaron en un error técnico del servidor (`500`) en lugar de un aviso comercial (ej. *"Este código venció; probá FIRST10"*).
- **Búsqueda frágil y limitada:** cada letra escrita dispara una consulta sin cancelar la anterior (`4,405` consultas pisándose entre sí). Como las búsquedas cortas responden más lento que las largas, un usuario que escribe `"ethiopia"` puede terminar viendo resultados de `"eth"`. Además, el buscador solo compara texto exacto en título y descripción: buscar por notas de sabor (`"floral"`, `"chocolate"`), método (`"V60"`) o con una letra mal escrita genera `0` resultados (`188` eventos registrados).

### 3.3 Experiencia de carga lenta y saltos visuales (Core Web Vitals)
Google clasifica la experiencia web en tres umbrales (*Bueno / Necesita mejora / Pobre*). Hoy la tienda falla en las tres dimensiones clave:
- **Velocidad de carga percibida (LCP — objetivo `≤ 2.5 s`):**
  - **Portada (Home):** **5.58 s** en desktop y **5.55 s** en mobile — principalmente por una imagen principal sin optimizar de **1.2 MB** y cargas encadenadas antes de mostrar la página.
  - **Ficha de producto (PDP):** **2.81–2.86 s** — la página espera a cargar datos paso a paso en el navegador antes de siquiera empezar a descargar la foto del café (casi el **79%** del tiempo se pierde esperando descubrir la imagen).
- **Estabilidad visual (CLS — objetivo `≤ 0.10`):**
  - **Búsqueda (`0.66` desktop / `0.36` mobile)** y **Producto (`0.21`)**: el banner promocional superior aparece tarde empujando todo el encabezado hacia abajo, y bloques como stock, reseñas y recomendaciones aparecen de golpe sin espacio reservado.
- **Fluidez al interactuar (INP — objetivo `≤ 200 ms`):**
  - **Catálogo (PLP):** **248–296 ms** en desktop y **208 ms** en mobile al aplicar filtros u ordenar productos, generando micro-congelamientos perceptibles.
- **Consumo de datos:** completar una compra descarga **6.51 MB** en **121 solicitudes** (en un e-commerce moderno optimizado el objetivo típico es `≤ 1.5 MB`).

### 3.4 Barreras de Accesibilidad (WCAG 2.2 AA)
La revisión del sitio identificó barreras que impiden comprar a personas con discapacidades visuales o motrices (y exponen al negocio a reclamos ADA/EAA):
- **Sin indicador de foco ni soporte de teclado:** el sitio oculta deliberadamente el borde de foco al tabular y construye navegación, tarjetas de producto, filtros, variantes y botones de compra con elementos no interactivos para teclado.
- **Carrito lateral inaccesible:** al abrirse no anuncia su rol de diálogo, no atrapa el foco adentro y no puede cerrarse con la tecla `Escape`.
- **Formularios e imágenes sin contexto:** los 9 campos de Checkout, los buscadores y el botón del carrito carecen de etiquetas legibles para lectores de pantalla; las fotos de productos y categorías no tienen texto alternativo (`alt`).
- **Bajo contraste visual:** **11 de 12** estilos de textos secundarios (precios de suscripción, notas de cata, etiquetas de variantes, textos del footer y placeholders) tienen contrastes entre `2.1:1` y `3.4:1`, muy por debajo del mínimo AA de `4.5:1`.

---

## 4. Qué SÍ funciona bien hoy (para no sobrerreaccionar)

Tan importante como señalar riesgos es confirmar dónde **no** hay un incendio:
- **Flujo desktop estable:** el `100%` de los recorridos estándar en desktop (`412/412`) completaron compra de principio a fin, con órdenes confirmadas y carrito persistente.
- **Capacidad del servidor holgada:** el servidor de producción utiliza actualmente menos de una cuarta parte de su memoria disponible y la base de datos pesa apenas `9.1 MB`. **No hay una crisis de infraestructura ni necesidad de aumentar gasto en servidores** para resolver los problemas anteriores.
- **Protección contra abuso operativa:** el límite de tráfico anónimo en la API funciona según diseño (frenó el `33.3%` de una ráfaga anónima con respuestas `429` controladas sin tumbar el servicio).

---

## 5. Alcance de los datos y qué cruzaríamos en un negocio real

> **Transparencia metodológica:** al tratarse de un entorno de laboratorio, el **98.7%** del tráfico capturado corresponde a recorridos sintéticos automatizados (bajo condiciones reales de red 4G y CPU 4x) y solo el **1.3%** (`87` muestras) a visitas manuales en desktop. Los hallazgos técnicos y funcionales son **100% reales y reproducibles** en producción, pero **no representan volumen de ventas real**.

Para cuantificar el impacto económico exacto antes de priorizar cambios frente al roadmap del trimestre, el siguiente paso junto a Producto y Analytics sería cruzar esta auditoría con cuatro métricas reales del negocio:

| Dato a cruzar (GA4 / CRM / BI) | Para dimensionar qué hallazgo |
| --- | --- |
| **% de sesiones y revenue en Mobile (`< 768px`)** | Cuantificar las ventas perdidas por semana debido al bloqueo de variantes en `390px`. |
| **Tasa de abandono en Checkout + tickets de soporte por envío/promos** | Medir el impacto real del drift de `$6.95` y los errores de cupones heredados. |
| **Tráfico orgánico (Search Console) y CPA de campañas pagas** | Estimar el retorno en adquisición de llevar Home (`5.6 s`) y PDP (`2.8 s`) a Core Web Vitals en verde. |
| **Tasa de conversión de sesiones con búsqueda vs. sin búsqueda** | Valorizar el impacto de reducir búsquedas sin resultados (`188` eventos) y eliminar errores de búsqueda. |
