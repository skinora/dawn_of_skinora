/**
 * sk-cart-neck-upsell.js — hals-tilbudet i handlekurven
 * ----------------------------------------------------------------------------
 * Bytter én Radiance Face mot ett Face + Neck-sett i ETT kall til
 * /cart/update.js, og tegner skuffen, /cart og kurvikonet på nytt fra
 * seksjonene i samme svar. Rabattkoder, notat og andre varer røres ikke:
 * update.js endrer bare linjene som er nevnt i «updates».
 *
 * Lytteren står på document fordi kurvens HTML byttes ut ved hver oppdatering.
 */
(function skCartNeckUpsell() {
  'use strict';

  if (window.__SK_NECK_UPSELL_BOUND) return;
  window.__SK_NECK_UPSELL_BOUND = true;

  const ERROR_TEXT = 'Noe gikk galt. Prøv igjen.';
  const DONE_TEXT = 'Radiance Neck er lagt til. Handlekurven er oppdatert.';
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

  function announce(context) {
    const region = document.getElementById(
      context === 'cart' ? 'cart-live-region-text' : 'CartDrawer-LiveRegionText'
    );
    if (!region) return;
    region.setAttribute('aria-hidden', 'false');
    /* Regionen er nettopp satt inn på nytt; den må stå i DOM-en før teksten
       endres, ellers leses den ikke opp. */
    region.textContent = '';
    setTimeout(() => {
      region.textContent = DONE_TEXT;
    }, 150);
  }

  /* Knappen forsvinner sammen med tilbudet. Fokus flyttes til settets linje, så
     tastatur- og skjermleserbrukere ikke havner øverst på siden. */
  function moveFocus(context, cart, setVariant) {
    const index = cart.items.findIndex((item) => item.variant_id === setVariant) + 1;
    const prefix = context === 'cart' ? 'CartItem-' : 'CartDrawer-Item-';
    const line = document.getElementById(prefix + index);
    const target = line && line.querySelector('.cart-item__name');
    if (context === 'cart') {
      if (target) target.focus({ preventScroll: true });
      return;
    }
    const drawer = document.getElementById('CartDrawer');
    const fallback = drawer && drawer.querySelector('.drawer__inner');
    if (drawer && typeof trapFocus === 'function') trapFocus(drawer, target || fallback);
  }

  /* Setter Face og settet tilbake hvis et mislykket kall likevel rakk å endre
     kurven (for eksempel når svaret forsvant på veien). */
  async function restore(before, face, setVariant) {
    const now = await request('cart.js');
    const isSet = (item) => item.variant_id === setVariant;
    const updates = {};
    if (quantityOf(now, isSet) !== quantityOf(before, isSet)) updates[setVariant] = quantityOf(before, isSet);

    const line = now.items.find((item) => item.key === face.key);
    if (line && line.quantity !== face.quantity) updates[face.key] = face.quantity;
    if (Object.keys(updates).length) await request('cart/update.js', { updates });

    if (!line) {
      const item = { id: face.variant_id, quantity: face.quantity };
      if (face.properties && Object.keys(face.properties).length) item.properties = face.properties;
      await request('cart/add.js', { items: [item] });
    }
  }

  async function swap(card, button) {
    const context = card.dataset.neckUpsell;
    const faceProduct = Number(card.dataset.faceProduct);
    const neckProduct = Number(card.dataset.neckProduct);
    const setVariant = Number(card.dataset.setVariant);
    const errorBox = card.querySelector('[data-neck-upsell-error]');
    const panels = document.querySelectorAll('#CartDrawer-CartItems, #main-cart-items');
    const isSet = (item) => item.variant_id === setVariant;

    busy = true;
    button.disabled = true;
    card.setAttribute('aria-busy', 'true');
    if (errorBox) errorBox.textContent = '';
    panels.forEach((panel) => panel.classList.add('cart__items--disabled'));

    let before = null;
    let face = null;
    let sent = false;

    try {
      /* Antallene leses ferskt: kurven kan være endret i en annen fane. */
      before = await request('cart.js');
      face = before.items.find((item) => item.product_id === faceProduct);
      const stale = !face || before.items.some((item) => item.product_id === neckProduct);
      const setBefore = quantityOf(before, isSet);

      /* Linjens key, ikke variant-ID: Face kan ligge på flere linjer. */
      const updates = stale ? {} : { [face.key]: face.quantity - 1, [setVariant]: setBefore + 1 };
      const list = targets();

      sent = !stale;
      const cart = await request('cart/update.js', {
        updates,
        sections: list.map((target) => target.section),
        sections_url: window.location.pathname,
      });

      if (!stale) {
        const isFace = (item) => item.product_id === faceProduct;
        const swapped =
          quantityOf(cart, isSet) === setBefore + 1 && quantityOf(cart, isFace) === quantityOf(before, isFace) - 1;
        if (!swapped) throw new Error('Kurven ble ikke som forventet');
      }
      sent = false;

      render(list, cart.sections);
      /* Samme kilde som Dawns egne mengdeendringer: kurven er alt tegnet, så
         den skal ikke hentes én gang til. */
      if (typeof publish === 'function' && typeof PUB_SUB_EVENTS !== 'undefined') {
        publish(PUB_SUB_EVENTS.cartUpdate, { source: 'cart-items', cartData: cart, variantId: setVariant });
      }
      if (!stale) {
        moveFocus(context, cart, setVariant);
        announce(context);
      }
    } catch (error) {
      console.error('[sk-cart-neck-upsell]', error);
      if (sent) {
        try {
          await restore(before, face, setVariant);
        } catch (restoreError) {
          console.error('[sk-cart-neck-upsell]', restoreError);
        }
      }
      button.disabled = false;
      card.removeAttribute('aria-busy');
      if (errorBox) errorBox.textContent = ERROR_TEXT;
      button.focus({ preventScroll: true });
    } finally {
      busy = false;
      panels.forEach((panel) => panel.classList.remove('cart__items--disabled'));
    }
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-neck-upsell-add]');
    if (!button) return;
    event.preventDefault();
    const card = button.closest('[data-neck-upsell]');
    if (!card || busy) return;
    swap(card, button);
  });
})();
