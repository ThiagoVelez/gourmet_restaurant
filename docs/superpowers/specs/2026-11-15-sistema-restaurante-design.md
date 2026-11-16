# Sistema de restaurante (POS para meseros, cocina y administración) — Diseño

Fecha: 2026-11-15
Estado: listo para aprobación

## 1. Intención y el porqué

El autor trabaja como mesero en un restaurante que usa **Loggro Restobar**. Quiere una
aplicación propia, desde cero, inspirada en Loggro pero que corrija lo que en el día a día
estorba:

1. **Tomar un pedido es lento**: demasiados toques entre elegir la mesa y enviar el pedido,
   y al entrar a una mesa hay que hacer scroll largo para encontrar los productos.
2. **Cuando se cae el internet la app falla** y hay que cerrarla y volverla a abrir, en
   pleno turno.

Además quiere algo que Loggro no le da al mesero: un **calendario de reservas** que todos
puedan usar, integrado con el plano de mesas.

Lo que se conserva de Loggro (según capturas del autor): el **plano de mesas** con mesas
libres (gris) y ocupadas (verde, con el total de la cuenta debajo), mesas especiales
(Caja, Domicilio, Domicilio por pagar, Mesa extra, Consumo personal, T2), comandas impresas
en impresoras térmicas divididas por destino, y un dashboard de ventas para dueño y
administrador.

**Éxito** = un mesero toma y envía un pedido típico en ~3 toques desde el plano de mesas,
las comandas salen en la impresora correcta aunque no haya internet, y nunca hay que
reiniciar la app durante el turno.

## 2. Metas, no-metas y anti-metas

### Metas (Fase 1)
- Plano de mesas en vivo (estado y total por mesa) compartido entre todos los celulares.
- Toma de pedidos rápida: categorías en pestañas, buscador, favoritos/"lo más pedido".
- Comandas divididas automáticamente: platos → impresora de cocina; bebidas → impresora de
  bar/caja (según la categoría del producto).
- Gestión del menú (dueño/administrador): productos con nombre, descripción, precio, foto,
  categoría; categorías como Cócteles, Extras, Almuerzos, etc.
- Apertura y cierre de turno por dueño/administrador; sin turno abierto los meseros no
  pueden operar.
- Calendario de reservas usable por todos los roles, visible en el plano de mesas.
- Dashboard de ventas dentro del restaurante (total, por mesero, por producto, por medio de
  pago). Cada mesero ve solo sus propias ventas.
- Funcionamiento completo sin internet (solo con el wifi del local).

### Fases posteriores (fuera de la Fase 1)
- **Fase 2**: sincronización con la nube para que el dueño vea el dashboard desde fuera.
- **Fase 3**: módulo opcional de facturación electrónica (DIAN), activable desde
  configuración.

### No-metas
- Apps nativas en tiendas (App Store / Play Store).
- Gestión de domicilios completa (rutas, repartidores). En Fase 1 "Domicilio" y
  "Domicilio por pagar" son mesas especiales como en Loggro.
- Inventario y recetas (descuento de insumos).
- Varias sedes.

### Anti-metas (fallaría aunque "funcione")
- Que tomar un pedido requiera más toques que en Loggro.
- Que algún error de red obligue a cerrar y reabrir la app.
- Que un pedido enviado se pierda o que una comanda se imprima dos veces.
- Que el plano de mesas de un mesero quede desactualizado respecto al de otro.

## 3. Restricciones

- Celulares de los meseros: Android y iPhone, cualquier navegador moderno.
- Impresoras térmicas de red (ESC/POS) en cocina y en bar/caja. Un celular no puede
  imprimir directamente de forma confiable; la impresión la hace el servidor local.
- Debe operar sin internet externo; solo con la red wifi del local.
- Moneda: pesos colombianos (COP), sin decimales, formato `$ 202.000`.
- Idioma de la interfaz: español.
- Un computador en el local (p. ej. el de caja) debe estar encendido durante el servicio.

## 4. Enfoques considerados

| Enfoque | Ventajas | Desventajas |
|---|---|---|
| **A. Servidor local en el restaurante + app web instalable (PWA) en los celulares** ✅ elegido | Funciona sin internet; impresión directa a las térmicas por la red local; sin tiendas de apps | Requiere un computador encendido en el local; ver el dashboard desde fuera necesita Fase 2 |
| B. Todo en la nube + programa de impresión en el local | Instalación simple; dueño ve todo desde cualquier lado | Sin internet las comandas no salen: repite el problema de Loggro |
| C. Apps nativas + nube | Más pulidas | Publicación en tiendas, dos plataformas, mucho más trabajo; mismo problema de internet que B |

**Elegido: A**, por el autor, porque es el único que resuelve de verdad la caída del
internet en pleno turno.

## 5. Decisiones del autor

- Enfoque A (servidor local + PWA).
- Roles: **Dueño**, **Administrador** (ambos acceso total) y **Mesero**.
- Los meseros ven solo sus propias ventas; dueño y administrador ven todo.
- Dueño y administrador gestionan el menú: productos con nombre, descripción, precio y foto,
  organizados en categorías.
- Comanda dividida: platos a la impresora de cocina, bebidas a la impresora de bar/caja.
- **Todos los roles (incluidos meseros) pueden crear reservas.** Datos: nombre, teléfono,
  número de personas, mesa y hora.
- Reserva visible en el plano de mesas antes de la hora (color distinto con nombre y hora).
- Aviso de choque si se reserva una mesa que ya tiene reserva a esa hora.
- **Apertura de turno**: solo dueño/administrador abren el turno; sin turno abierto los
  meseros ven "Esperando apertura del turno" y no pueden tomar pedidos. Cierre de turno al
  final del día con resumen.
- Fases: 1 (operación), 2 (nube), 3 (facturación electrónica).
- **Cobro en caja**: cuando el cliente paga, el mesero lleva el dinero a la caja y ahí se
  registra el pago. Los meseros no registran pagos desde su celular.
- **Mesas compartidas**: cualquier mesero puede agregar productos a una mesa abierta por otro.
- **Dividir la cuenta** entre comensales: por productos individuales o agrupando productos
  (como en Loggro).
- **Extras/adiciones con precio** asociadas a un plato (p. ej. "+ queso"), que se cobran y
  salen en la comanda junto al plato.
- Los celulares de los meseros son **personales** (no del restaurante).

## 6. Diseño funcional

### 6.1 Roles y acceso
- **Mesero**: entra con **PIN de 4 dígitos** *(decisión de Claude)*. Puede: ver plano,
  tomar pedidos (también en mesas abiertas por otros meseros), enviar comandas, pedir
  precuenta, dividir la cuenta, crear/editar reservas, ver sus ventas. No registra pagos.
- **Administrador / Dueño**: entran con usuario y contraseña *(decisión de Claude)*. Todo lo
  anterior más: abrir/cerrar turno, cobrar, anular productos enviados, gestionar menú,
  mesas, impresoras, usuarios, ver dashboard completo.
- **Registro de meseros** (decisión del autor): dueño/admin registran al mesero solo con su
  **nombre**; el sistema le **asigna automáticamente un PIN** de 4 dígitos único, que se
  muestra una vez al admin para entregárselo (con opción de imprimirlo en la impresora de
  caja). Si el mesero lo olvida, dueño/admin pueden **generar un PIN nuevo**. El sistema no
  asigna PINs triviales (0000, 1234, 1111…) *(decisión de Claude)*.
- **Cajero** (decisión del autor): es una persona distinta del dueño, con los mismos
  permisos que el administrador. Se registra como usuario Administrador (en la interfaz se
  muestra como "Administrador / Cajero"). Cada cobro y cierre de turno registra quién lo hizo.
  El dueño normalmente no está en el local y supervisa (Fase 2 le permitirá hacerlo desde fuera).
- Dueño y Administrador tienen los mismos permisos en Fase 1 *(decisión de Claude)*; la
  diferencia es solo nominal (el dueño puede crear administradores).

### 6.2 Turno
- Estado global: `cerrado` | `abierto`.
- Abrir turno: dueño/admin, con base de caja opcional (monto en efectivo).
- Con turno cerrado, los meseros ven la pantalla de espera; la app se actualiza sola cuando
  se abre (no hay que recargar).
- Cerrar turno: no se permite si hay mesas con cuenta abierta (excepto "Domicilio por
  pagar"); la app lista cuáles. Al cerrar se genera el resumen del turno: ventas totales,
  por mesero, por medio de pago, propinas por mesero, cortesías, base de caja y efectivo
  esperado en caja. Se puede imprimir en la impresora de caja.
- Todas las ventas quedan asociadas al turno en que se hicieron.

### 6.3 Plano de mesas
- Mesas posicionadas en una cuadrícula; dueño/admin las crean, nombran y ubican
  (arrastrar en modo edición) *(decisión de Claude: cuadrícula con arrastrar)*.
- Mesas especiales iguales a Loggro: Caja, Domicilio, Domicilio por pagar, Mesa extra,
  Consumo personal. *(Decisiones de Claude:)*
  - Cualquier mesa marcada como "múltiple" (por defecto Caja, Domicilio, Domicilio por
    pagar, Mesa extra) puede tener **varias cuentas abiertas a la vez**, cada una con un
    nombre (p. ej. "Domicilio – Calle 10"). Las mesas normales tienen una cuenta.
  - "Domicilio por pagar" es la única cuya cuenta puede **pasar al turno siguiente**; no
    bloquea el cierre de turno y aparece en el resumen como pendiente.
  - "Consumo personal" (comida del personal) se registra como **cortesía**: no suma a
    ventas ni propinas y aparece aparte en reportes.
- Estados con color: libre (gris), ocupada (verde, con total), **reservada próximamente**
  (amarillo, con nombre y hora; desde 1 hora antes de la reserva), precuenta pedida
  (azul) *(colores amarillo y azul: decisión de Claude)*.
- Actualización en tiempo real en todos los dispositivos.

### 6.4 Toma de pedido (flujo de ~3 toques)
1. Tocar una mesa en el plano → se abre la pantalla de pedido de esa mesa.
2. Tocar productos: cada toque suma 1; aparecen arriba los **favoritos / más pedidos**,
   debajo pestañas de categorías y un buscador fijo. Sin scroll largo.
3. Tocar **Enviar** → se crean las comandas y se imprimen.

Detalles:
- **Barra de búsqueda** siempre visible arriba (como en Loggro), que busca por **nombre del
  producto, nombre de la categoría o código**, sin importar tildes ni mayúsculas y con
  palabras parciales ("chur" → Churrasco). Los resultados se pueden tocar directamente para
  sumarlos a la mesa, y el texto se mantiene para agregar varios seguidos (botón ✕ para
  borrar).
- Mejora frente a Loggro: en lugar de categorías que se despliegan una debajo de otra
  (acordeón con scroll largo), las categorías van en **pestañas con foto** y se ve una sola
  categoría a la vez.
- Mantener presionado un producto (o tocar la línea en el resumen) permite: cambiar
  cantidad, agregar nota ("sin cebolla", "término medio") y agregar **adiciones**.
- **Adiciones (extras)**: cada producto puede tener una lista de adiciones con precio
  (p. ej. "+ queso $3.000"), definidas por dueño/admin. Una adición suma su precio a la
  línea del plato y sale en la comanda debajo de su plato, en la misma impresora.
  Las adiciones son opcionales y no agregan toques si no se usan.
- Lo ya enviado queda bloqueado; un nuevo envío imprime **solo lo nuevo**.
- Quitar un producto ya enviado (anulación) requiere dueño/admin y se imprime una comanda
  de anulación en el destino correspondiente *(decisión de Claude)*.
- Cualquier mesero puede agregar productos a una mesa abierta por otro (decisión del autor).
  La venta y la propina se acreditan al mesero que abrió la mesa *(decisión de Claude)*;
  cada línea guarda qué mesero la agregó, para auditoría.
- Se puede mover la cuenta de una mesa a otra *(decisión de Claude)*.

### 6.5 Comandas e impresión
- Cada **categoría** tiene un destino de impresión (Cocina o Bar/Caja); un producto puede
  sobrescribir el destino de su categoría.
- Al enviar un pedido el servidor agrupa los ítems nuevos por destino y manda una comanda a
  cada impresora: mesa, mesero, hora, ítems, cantidades y notas.
- Impresoras configurables por IP desde administración (con botón "imprimir prueba").
- Si una impresora no responde, la comanda queda en cola y se reintenta; la app muestra un
  aviso visible en el plano ("Impresora de cocina sin conexión") y permite reimprimir.
- **Precuenta**: el mesero puede imprimir la cuenta de la mesa en la impresora de caja.

### 6.6 Cobro
- **El cobro se registra en caja** (decisión del autor): el mesero recibe el dinero en la
  mesa y lo lleva a la caja, donde dueño/admin registran el pago. Desde el plano, la mesa
  queda en azul ("precuenta pedida") hasta que caja la cobra.
- **Dividir la cuenta** (decisión del autor): antes de cobrar, la cuenta de una mesa se puede
  dividir en varias subcuentas, moviendo productos individuales o grupos de productos a cada
  una (incluso partiendo cantidades: 3 cervezas → 2 y 1). Cada subcuenta tiene su precuenta,
  su propina y su cobro. Mesero y caja pueden dividir.
- Medios de pago: efectivo, tarjeta, transferencia (Nequi/Daviplata/otros). Se permite
  dividir el pago entre varios medios.
- Propina voluntaria sugerida del 10 %, editable o eliminable (como es costumbre en
  Colombia) *(decisión de Claude)*.
- **Impuestos** *(decisión de Claude; confirmar con el dueño)*: los precios del menú
  **incluyen** el impuesto. Cada producto tiene una tarifa configurable (impoconsumo 8 %,
  IVA 19 % o exento; por defecto impoconsumo 8 %). La propina se calcula sobre el subtotal
  **sin impuesto**. Recibos y reportes muestran base, impuesto y propina por separado; se
  guardan los tres valores por venta para que la Fase 3 no requiera migración.
- Al cobrar, la mesa vuelve a libre y la venta queda registrada en el turno.
- Se imprime un recibo (no es factura electrónica en Fase 1).
- Todo se guarda en pesos enteros (sin decimales); el redondeo de impuestos es por línea.

### 6.7 Menú (administración)
- Categorías: nombre, orden, destino de impresión, foto opcional.
- Productos: código opcional (único, p. ej. "205"), nombre, descripción, precio, foto (subida desde el celular o PC, se redimensiona
  en el servidor), categoría, disponible/agotado, favorito.
- Un producto marcado como agotado aparece deshabilitado para los meseros.

### 6.8 Reservas
- Vista por día (lista por hora) y vista por mes (días con conteo de reservas).
- Campos: nombre, teléfono, número de personas, mesa, fecha y hora. Opcional: nota.
- Queda registrado quién creó y quién modificó cada reserva.
- Acciones: crear, editar, cancelar, marcar "llegó" (abre la mesa).
- **Choque**: se asume que una reserva ocupa la mesa **2 horas** *(decisión de Claude)*;
  si una nueva reserva se cruza con otra de la misma mesa, la app avisa y permite
  confirmar igual o cambiar de mesa.
- En el plano, la mesa aparece "reservada próximamente" desde 1 hora antes.

### 6.9 Dashboard de ventas
- Filtros: turno actual, hoy, rango de fechas.
- Indicadores: ventas totales, número de cuentas, ticket promedio, propinas.
- Ventas por mesero, por producto (top), por categoría y por medio de pago.
- El mesero ve la misma pantalla filtrada solo a sus ventas.

## 7. Diseño técnico (decisiones de Claude)

- **Servidor local**: Node.js + TypeScript, Fastify, base de datos **SQLite** (archivo en el
  computador del local, con copias de seguridad diarias automáticas a una carpeta).
- **Tiempo real**: WebSocket para el plano de mesas, turno, reservas y estado de impresoras.
- **Cliente**: React + TypeScript + Vite (app web; ver acceso abajo); diseño pensado primero
  para celular, usable también en tablet/PC para administración.
- **Impresión**: ESC/POS por TCP (puerto 9100) a las impresoras de red, desde el servidor.
- **Resiliencia de red (wifi del local)**: cada envío de pedido lleva un identificador único
  (idempotencia) para que un reintento no duplique comandas; si el celular pierde el wifi un
  momento, el pedido queda en cola en el teléfono y se envía solo al reconectar, mostrando
  "pendiente de envío". La app se reconecta sola al WebSocket; nunca hay que reiniciarla.
- **Acceso desde celulares personales**: los meseros abren la app en el navegador por el
  wifi del local usando la **IP fija** del servidor (p. ej. `http://192.168.1.50`; se
  muestra como código QR en la pantalla de caja) y la guardan como ícono en la pantalla de
  inicio. No se instala nada en los celulares. Como es HTTP en red local (sin service
  worker), la cola de pedidos pendientes se guarda en `localStorage`. Mejora futura
  opcional: dominio propio con certificado para tener PWA instalable completa.
- **Instalación**: un instalador o script que deja el servidor arrancando solo al encender
  el computador.
- **Pruebas**: pruebas automáticas del servidor (pedidos, comandas, turnos, reservas) y del
  flujo de pedido en el cliente; un simulador de impresora para desarrollar sin hardware.

## 8. Lo que queda a criterio del constructor

- Estructura de carpetas, librerías específicas de UI y de impresión.
- Esquema exacto de la base de datos.
- Diseño visual detallado (colores, tipografía), respetando los estados de color de 6.3.
- Mecanismo exacto de copias de seguridad.
- Cómo se distribuye/instala el servidor (Windows es lo más probable en caja).
