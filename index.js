const express = require('express');
const puppeteer = require('puppeteer');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const axios = require('axios');

const app = express();
app.use(express.json());
app.use(cors());

const PORT = process.env.PORT || 3000;

// Delay helper
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Scraping
async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      const distance = 600;
      const interval = 200;
      let prevHeight = 0;
      const timer = setInterval(() => {
        window.scrollBy(0, distance);
        const currentHeight = document.documentElement.scrollHeight || document.body.scrollHeight;
        if (currentHeight === prevHeight) {
          clearInterval(timer);
          resolve();
        }
        prevHeight = currentHeight;
      }, interval);
    });
  });
}

async function scrapeCars() {
  const browser = await puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--no-first-run',
      '--no-zygote',
      '--single-process',
      '--disable-gpu'
    ]
  });
  const page = await browser.newPage();

  let allCars = [];
  const baseUrl = 'https://www.sacsuperstore.com';
  let currentPage = `${baseUrl}/used-inventory/index.htm?start=0`;

  while (true) {
    await page.goto(currentPage, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.vehicle-card[data-index]', { timeout: 20000 });
    await autoScroll(page);
    await delay(500);

    const cars = await page.evaluate(() => {
      const cards = document.querySelectorAll('.vehicle-card[data-index]');
      const getTextFromLi = (card, keyword) => {
        const li = Array.from(card.querySelectorAll('li'))
          .find(li => li.innerText && li.innerText.toLowerCase().includes(keyword.toLowerCase()));
        return li ? li.innerText.trim() : '';
      };
      const text = (el) => (el && el.innerText ? el.innerText.trim() : '');

      return Array.from(cards).map(card => {
        const title = text(card.querySelector('.vehicle-card-title span'));
        const price = text(card.querySelector('.price-value')) ||
                      text(card.querySelector('dd.final-price .price-value')) ||
                      text(card.querySelector('.primary-price'));
        const mileage = text(card.querySelector('.odometer')) ||
                        getTextFromLi(card, 'odometer') ||
                        getTextFromLi(card, 'miles');
        const stock = getTextFromLi(card, 'stock');
        const vin = getTextFromLi(card, 'vin');
        const transmission = getTextFromLi(card, 'speed') || getTextFromLi(card, 'transmission');
        const engine = getTextFromLi(card, 'engine');
        const exterior = getTextFromLi(card, 'exterior');
        const interior = getTextFromLi(card, 'interior');

        const primaryImg =
          card.querySelector('.vehicle-card-media-container .slick-slide.slick-active img')?.src ||
          card.querySelector('.vehicle-card-media-container img.w-100')?.src ||
          card.querySelector('.vehicle-card-media-container img')?.src || '';

        const allImages = Array.from(card.querySelectorAll('.vehicle-card-media-container img'))
          .map(img => img.src)
          .filter(src => src && src.startsWith('http'));

        return { title, price, mileage, stock, vin, transmission, engine, exterior, interior, image: primaryImg, allImages };
      });
    });

    allCars = allCars.concat(cars);

    const nextPageHref = await page.evaluate(() => {
      const nextLi = document.querySelector('li.pagination-next');
      const a = nextLi?.querySelector('a');
      const isDisabled = nextLi?.classList.contains('disabled');
      return (!isDisabled && a) ? a.getAttribute('href') : null;
    });

    if (!nextPageHref) break;
    currentPage = `${baseUrl}${nextPageHref}`;
  }

  await browser.close();
  return allCars;
}

// Descarga imágenes temporalmente
async function downloadImages(urls) {
  const folder = path.join('/tmp', 'tmp_images');
  if (!fs.existsSync(folder)) fs.mkdirSync(folder);
  const paths = [];

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const ext = path.extname(url.split('?')[0]) || '.jpg';
    const filePath = path.join(folder, `img_${Date.now()}_${i}${ext}`);
    const response = await axios({ url, responseType: 'arraybuffer' });
    fs.writeFileSync(filePath, response.data);
    paths.push(filePath);
  }

  return paths;
}

// Publicar auto en Marketplace
async function publicarEnMarketplace(car) {
  const browser = await puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--no-first-run',
      '--no-zygote',
      '--single-process',
      '--disable-gpu'
    ]
  });

  const page = await browser.newPage();
  await page.goto('https://www.facebook.com/marketplace/create/vehicle', { waitUntil: 'networkidle2' });
  await page.waitForSelector('input[name="title"]');

  await page.type('input[name="title"]', car.title);
  await page.type('input[name="price"]', car.price.replace(/[^\d]/g, ''));
  await page.type(
    'textarea[name="description"]',
    `Kilometraje: ${car.mileage}\nMotor: ${car.engine}\nTransmisión: ${car.transmission}\nColor: ${car.exterior} / ${car.interior}\nVIN: ${car.vin}`
  );

  const inputFile = await page.$('input[type="file"]');
  if (inputFile) {
    const imagePaths = await downloadImages(car.allImages);
    await inputFile.uploadFile(...imagePaths);
    console.log(`Subidas ${imagePaths.length} imágenes`);
  }

  console.log('Formulario listo. Revisa y publica manualmente.');
}

app.post('/scrape-inventory', async (req, res) => {
  try {
    const cars = await scrapeCars();
    res.json({ success: true, cars });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/publish-car', async (req, res) => {
  const { car } = req.body;
  if (!car) return res.status(400).json({ success: false, error: 'No se proporcionó coche' });

  try {
    await publicarEnMarketplace(car);
    res.json({ success: true, message: 'Formulario abierto con datos e imágenes del coche' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.listen(PORT, () => console.log(`Server escuchando en host:${PORT}`));
