/**
 * sk-cart-neck-upsell.js — hals-tilbudet i handlekurven
 * ----------------------------------------------------------------------------
 * Bytter én Radiance Face mot ett Face + Neck-sett i ETT kall til
 * /cart/update.js, og tegner skuffen, /cart og kurvikonet på nytt fra
 * seksjonene i samme svar. Rabattkoder, notat og andre varer røres ikke:
 * update.js endrer bare linjene som er nevnt i «updates».
 *
 * Settet vises som to masker (snippets/sk-cart-set-rows.liquid). Fjernes den ene,
 * byttes settet mot den andre på samme måte.
 *
 * Lytteren står på document fordi kurvens HTML byttes ut ved hver oppdatering.
 */
(function skCartNeckUpsell() {
  'use strict';

  if (window.__SK_NECK_UPSELL_BOUND) return;
  window.__SK_NECK_UPSELL_BOUND = true;

  const ERROR_TEXT = 'Noe gikk galt. Prøv igjen.';
  const ADDED_TEXT = 'Radiance Neck er lagt til. Handlekurven er oppdatert.';
  const REMOVED_TEXT = 'Handlekurven er oppdatert.';
  /* Egen vakt i tillegg til disabled: kortet kan bli tegnet på nytt (med en
     frisk, aktiv knapp) mens forespørselen fortsatt er underveis. */
  let busy = false;

  const root = () => (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';

  async function request(path, body) {
    const options = body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(body),
        }
      : { headers: { Accept: 'application/json' }, cache: 'no-store' };
    const response = await fetch(root() + path, options);
    if (!response.ok) throw new Error(path + ' svarte ' + response.status);
    return response.json();
  }

  const quantityOf = (cart, test) => cart.items.filter(test).reduce((sum, item) => sum + item.quantity, 0);

  /* Hva som skal tegnes på nytt: seksjons-ID → [beholder, selector]. */
  function targets() {
    const list = [
      { section: 'cart-drawer', container: '#CartDrawer', selector: '.drawer__inner' },
      { section: 'cart-icon-bubble', container: '#cart-icon-bubble', selector: '.shopify-section' },
    ];
    ['main-cart-items', 'main-cart-footer'].forEach((id) => {
      const element = document.getElementById(id);
      if (element) list.push({ section: element.dataset.id, container: '#' + id, selector: '.js-contents' });
    });
    return list.filter((target) => document.querySelector(target.container));
  }

  function render(list, sections) {
    list.forEach(({ section, container, selector }) => {
      const html = sections && sections[section];
      if (!html) return;
      const source = new DOMParser().parseFromString(html, 'text/html').querySelector(selector);
      const holder = document.querySelector(container);
      if (source && holder) (holder.querySelector(selector) || holder).innerHTML = source.innerHTML;
    });
  }

  function announce(context, text) {
    const region = document.getElementById(
      context === 'cart' ? 'cart-live-region-text' : 'CartDrawer-LiveRegionText'
    );
    if (!region) return;
    region.setAttribute('aria-hidden', 'false');
    /* Regionen er nettopp satt inn på nytt; den må stå i DOM-en før teksten
       endres, ellers leses den ikke opp. */
    region.textContent = '';
    setTimeout(() => {
      region.textContent = text;
    }, 150);
  }

  /* Knappen forsvinner når kurven tegnes på nytt. Fokus flyttes til linjen som
     ble endret, så tastatur- og skjermleserbrukere ikke havner øverst. */
  function moveFocus(context, cart, variantId) {
    const index = cart.items.findIndex((item) => item.variant_id === variantId) + 1;
    const id = (context === 'cart' ? 'CartItem-' : 'CartDrawer-Item-') + index;
    const line = document.getElementById(id + '-neck') || document.getElementById(id);
    const target = line && line.querySelector('.cart-item__name');
    if (context === 'cart') {
      if (target) target.focus({ preventScroll: true });
      return;
    }
    const drawer = document.getElementById('CartDrawer');
    const fallback = drawer && drawer.querySelector('.drawer__inner');
    if (drawer && typeof trapFocus === 'function') trapFocus(drawer, target || fallback);
  }

  /* Setter de berørte variantene tilbake hvis et mislykket kall likevel rakk å
     endre kurven (for eksempel når svaret forsvant på veien). */
  async function restore(before, variants) {
    const now = await request('cart.js');
    const touched = (item) => variants.includes(item.variant_id);
    const updates = {};
    const missing = [];

    now.items.filter(touched).forEach((item) => {
      const old = before.items.find((line) => line.key === item.key);
      const quantity = old ? old.quantity : 0;
      if (quantity !== item.quantity) updates[item.key] = quantity;
    });
    before.items.filter(touched).forEach((item) => {
      if (now.items.some((line) => line.key === item.key)) return;
      const line = { id: item.variant_id, quantity: item.quantity };
      if (item.properties && Object.keys(item.properties).length) line.properties = item.properties;
      missing.push(line);
    });

    if (Object.keys(updates).length) await request('cart/update.js', { updates });
    if (missing.length) await request('cart/add.js', { items: missing });
  }

  /* Felles bytte. plan(kurven) gir { updates, expected } — expected er antall
     per variant etterpå — eller null når kurven alt er endret i en annen fane.
     Da tegnes den bare på nytt. */
  async function swap({ context, button, errorBox, plan, focusVariant, text }) {
    const panels = document.querySelectorAll('#CartDrawer-CartItems, #main-cart-items');
    const byVariant = (id) => (item) => item.variant_id === Number(id);

    busy = true;
    button.disabled = true;
    if (errorBox) errorBox.textContent = '';
    panels.forEach((panel) => panel.classList.add('cart__items--disabled'));

    let before = null;
    let change = null;
    let sent = false;

    try {
      /* Antallene leses ferskt: kurven kan være endret i en annen fane. */
      before = await request('cart.js');
      change = plan(before);
      const list = targets();

      sent = Boolean(change);
      const cart = await request('cart/update.js', {
        updates: change ? change.updates : {},
        sections: list.map((target) => target.section),
        sections_url: window.location.pathname,
      });

      if (change) {
        const matches = Object.entries(change.expected).every(
          ([id, quantity]) => quantityOf(cart, byVariant(id)) === quantity
        );
        if (!matches) throw new Error('Kurven ble ikke som forventet');
      }
      sent = false;

      render(list, cart.sections);
      /* Samme kilde som Dawns egne mengdeendringer: kurven er alt tegnet, så
         den skal ikke hentes én gang til. */
      if (typeof publish === 'function' && typeof PUB_SUB_EVENTS !== 'undefined') {
        publish(PUB_SUB_EVENTS.cartUpdate, { source: 'cart-items', cartData: cart, variantId: focusVariant });
      }
      if (change) {
        moveFocus(context, cart, focusVariant);
        announce(context, text);
      }
    } catch (error) {
      console.error('[sk-cart-neck-upsell]', error);
      if (sent) {
        try {
          await restore(before, Object.keys(change.expected).map(Number));
        } catch (restoreError) {
          console.error('[sk-cart-neck-upsell]', restoreError);
        }
      }
      button.disabled = false;
      if (errorBox) errorBox.textContent = ERROR_TEXT;
      button.focus({ preventScroll: true });
    } finally {
      busy = false;
      panels.forEach((panel) => panel.classList.remove('cart__items--disabled'));
    }
  }

  /* «Ja, ta med halsen»: én Face → ett sett. */
  function addNeck(button) {
    const card = button.closest('[data-neck-upsell]');
    const faceProduct = Number(card.dataset.faceProduct);
    const neckProduct = Number(card.dataset.neckProduct);
    const setVariant = Number(card.dataset.setVariant);

    return swap({
      context: card.dataset.neckUpsell,
      button,
      errorBox: card.querySelector('[data-neck-upsell-error]'),
      focusVariant: setVariant,
      text: ADDED_TEXT,
      plan(cart) {
        const face = cart.items.find((item) => item.product_id === faceProduct);
        if (!face || cart.items.some((item) => item.product_id === neckProduct)) return null;
        const sets = quantityOf(cart, (item) => item.variant_id === setVariant);
        const faces = quantityOf(cart, (item) => item.variant_id === face.variant_id);
        return {
          /* Linjens key, ikke variant-ID: Face kan ligge på flere linjer. */
          updates: { [face.key]: face.quantity - 1, [setVariant]: sets + 1 },
          expected: { [face.variant_id]: faces - 1, [setVariant]: sets + 1 },
        };
      },
    });
  }

  /* Søppelbøtta på én av de to maskene i settet: settet → den andre masken. */
  function removeFromSet(button) {
    const setVariant = Number(button.dataset.setVariant);
    const keepVariant = Number(button.dataset.keepVariant);

    return swap({
      context: button.dataset.setRemove,
      button,
      errorBox: button.closest('td').querySelector('[data-neck-upsell-error]'),
      focusVariant: keepVariant,
      text: REMOVED_TEXT,
      plan(cart) {
        const sets = quantityOf(cart, (item) => item.variant_id === setVariant);
        if (!sets) return null;
        const line = cart.items.find((item) => item.variant_id === keepVariant);
        const kept = quantityOf(cart, (item) => item.variant_id === keepVariant);
        return {
          updates: { [setVariant]: 0, [line ? line.key : keepVariant]: (line ? line.quantity : 0) + sets },
          expected: { [setVariant]: 0, [keepVariant]: kept + sets },
        };
      },
    });
  }

  document.addEventListener('click', (event) => {
    const add = event.target.closest('[data-neck-upsell-add]');
    const remove = event.target.closest('[data-set-remove]');
    if (!add && !remove) return;
    event.preventDefault();
    if (busy) return;
    if (add) addNeck(add);
    else removeFromSet(remove);
  });
})();
