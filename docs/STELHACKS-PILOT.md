# StelHacks için 200–300 proje değerlendirme pilotu

**Öneri** Her projede aynı ölçütlerle kısa bir kod okuması yapın. Ardından ikinci tur kapasitesini sınırdaki projeler, eksik kanıtlar ve rastgele kalite kontrolü arasında paylaşın. Jüri tüm raporları görebilmeli ve her projeyi yeniden incelemeye alabilmeli.

SprintOS bir projeyi tek istekte değerlendirir. [StelHacks istemcisi](https://github.com/emirykl/StelHacks/blob/63d4406953219aa81ad3b870e2213cd0673edc42/backend/reviewer/src/sprintos.ts) beş işi paralel yürütür, proje notlarını ve etkinliğin kriterlerini gönderir. [Ağırlık hesabı](https://github.com/emirykl/StelHacks/blob/63d4406953219aa81ad3b870e2213cd0673edc42/backend/reviewer/src/schema.ts) istemcide yapılır. Bu tasarımda proje kuyruğu ve kalıcı raporlar platformda kalır. SprintOS seçim, ödül veya ödeme kararı vermez.

## Bütçe

22 Aralık 2026 için planlama örneği. Her proje için bir GitHub deposu, ikinci tur için proje sayısının %10'u varsayıldı. Tutarlar yalnızca model çağrılarını kapsar.

| Senaryo | 200 + 20 | 250 + 25 | 300 + 30 | 300 projede en çok GitHub isteği |
| --- | ---: | ---: | ---: | ---: |
| Her projede tek derin inceleme | $25,52 | $31,91 | $38,29 | 12.900 |
| Her iki turda GPT-5.6, ilk turda üstveri | $10,37 | $12,97 | $15,56 | 1.890 |
| GPT-5.4 mini ile üstveri, ardından GPT-5.6 | $3,73 | $4,66 | $5,59 | 1.890 |
| **GPT-5.4 mini ile kod örneği, ardından GPT-5.6** | **$4,38** | **$5,48** | **$6,57** | **3.390** |

- [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) için bir milyon giriş / çıkış tokenı $0,75 / $4,50. [GPT-5.6 Sol](https://developers.openai.com/api/docs/models/gpt-5.6-sol) için $5 / $30. Fiyatları her etkinlikten önce kontrol edin.
- Eski Beaver402 denemesindeki **tek** projenin üstveri okuması 1.970 / 975, derin okuması 19.794 / 955 token kullanmıştı. Yeni kod örnekleme senaryosu için **varsayım** 5.000 / 1.200 token. Yeni istem, model ve gerçek kriter sayısı bu değerleri değiştirecek. Önbellek indirimi, tekrarlar, depolama, ağ ve jüri emeği hesaba katılmadı. Tablodaki rakamlar harcama sınırı veya performans ölçümü değildir.
- Örneğin 300 proje ve 30 ikinci tur için örneklemeli tutar 300 × $0,00915 + 30 × $0,12762. 30 ilave derin inceleme yaklaşık $3,83 ekler. Planı `pnpm review:pilot 300 30` ile yeniden hesaplayın.
- [OpenAI Batch](https://developers.openai.com/api/docs/guides/batch) uygun asenkron işler için %50 indirim ve 24 saatlik işlem penceresi sunuyor. Bu seçenek mevcut senkron API'ye dahil edilmedi. Ertesi gün sonuçlanabilecek etkinliklerde, dosya saklama ve silme koşulları platformla netleştikten sonra düşünülebilir.

## Örnek kriterler

Organizatör her kategorinin kriterlerini, beklediği kanıt türünü ve ağırlıklarını başvurular kapanmadan belirler. Aşağıdaki dağılım pilot önerisidir. Etkinliğin kayıtlı kriterleri önceliklidir.

| Kriter | Ağırlık | Puanı destekleyen kanıt | Jüri kontrolü |
| --- | ---: | --- | --- |
| Teknik uygulama | %30 | `source` ile ana işlev ve hata yolu | Örnek dosya uygulamayı temsil ediyor mu? |
| Stellar kullanımı | %25 | `source` ile asıl akıştaki ağ veya kontrat çağrısı | Dağıtım ve işlem kayıtları doğru ağda mı? |
| Ürün ve demo | %20 | `demo` ile kullanıcı akışının okunabilen kısmı | Jüri videoyu izledi mi, ana akış gerçekten çalışıyor mu? |
| Sorun ve kullanıcı değeri | %15 | Hedef kullanıcı, sorun ve ölçülebilir sonuç için belge | İddialar bağımsız kanıtla destekleniyor mu? |
| Tekrar üretilebilirlik | %10 | Kurulum adımları ve test çıktısı | Test sonucu incelenen sürüme mi ait? |

Örnek puan çapaları teknik uygulama için şöyle kullanılabilir. Ana işlevin açıkça sabit bir örnek değer döndürmesi 0–24, çalışan ana yol ve eksik hata kontrolü 25–79, gereken yolların kanıtla gösterilmesi 80–100 aralığına girer. Dosya okunamadıysa `cannot_verify` kullanılır. Bir testin kaynak kodunu okumak testin çalıştığını göstermez. Salt güvenlik uyarısı puanı değiştirmez.

## Pilot ayarları

Aşağıdaki ayarları önce ayrı bir test dağıtımında deneyin. Model ve örnekleme ayarları dağıtımın bütün Review API anahtarlarına uygulanır. Mevcut varsayılanlar otomatik değiştirilmedi.

```dotenv
SPRINTOS_REVIEW_STANDARD_MODEL=gpt-5.4-mini
SPRINTOS_REVIEW_STANDARD_SOURCE=sample
SPRINTOS_REVIEW_DEEP_MODEL=gpt-5.6
```

1. GitHub için yalnızca herkese açık depoları okuyabilen ayrı bir `SPRINTOS_GITHUB_PUBLIC_TOKEN` tanımlayın. [GitHub REST kotaları](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) kimliksiz erişimde IP başına saatte 60, standart kullanıcı doğrulamasında saatte 5.000 istektir. İkincil limitler ve aynı hesaptaki diğer çağrılar kullanılabilir kapasiteyi azaltabilir. İstek sayısı bir repo için üstveride 2, örneklemede en fazla 7, derin incelemede en fazla 43. Birden çok GitHub bağlantısı bu hesabı değiştirir.
2. Birden çok sunucuda aynı [Redis REST](https://upstash.com/docs/redis/features/restapi) hizmetini `SPRINTOS_REDIS_REST_URL` ve `SPRINTOS_REDIS_REST_TOKEN` ile ayarlayın. İkisi de boşsa limitler her süreç için ayrıdır. Örneğin bir saatlik 330 çağrılık pilotta, tekrar payı dahil 400 istek/saat kapasiteli bir anahtar planlayın. Varsayılan 20 istek/saat. Sağlayıcı harcama ve hız limitlerini ayrıca kontrol edin.
3. Aynı sürümü değerlendirmek için mümkünse depo kökünü `https://github.com/owner/repo/tree/<commit-sha>` biçiminde gönderin. Dal adı değişebilir. Model sürümünü, `evaluation.rubric_hash`, rapor hash'ini ve gerçek kullanım bilgisini platformda kayıt altına alın. İstek başına bir rapor döner. Ağ kopması sonrası tekrar çağrı ek maliyet oluşturabilir.
4. **StelHacks istemci değişikliği** İstemci bugün kendi ağırlıklı puanını üretirken bütün sayısal kriterleri kullanıyor. `cannot_verify` için v1 uyumluluk değeri 50'dir. Sıralamadan önce bu kayıtları ayırın. Herhangi bir eksikte SprintOS'un `evaluation.weighted_score` alanı boş kalır. Mevcut istemcinin bu alanı okumadığına dikkat edin. Ağırlıkları iki kez uygulamayın. `evidence_type` ve `weight_bps` ile ilgili ayrıntılar [API belgesinde](REVIEW-API.md).
5. Örnek bir ikinci turda 30 yerin 15'ini karar sınırındaki projelere, 10'unu düşük güven veya eksik kanıta, 5'ini kategori bazlı rastgele kontrole ayırın. Kalan belirsiz projeleri insan incelemesine alın. Erişilemeyen demo veya video için jüriye özgün bağlantıyı gösterin. Otomatik eleme yapmayın.

## Kaliteyi ölçme

[Değerlendirme rehberindeki](https://developers.openai.com/api/docs/guides/evaluation-best-practices) insan puanlarıyla karşılaştırma yaklaşımını kullanın. Farklı kategorilerden yaklaşık 30 projeyi iki jüri üyesi birbirlerinin ve modelin notlarını görmeden puanlasın. Kriter anlaşmazlıklarını görüşüp referans puanı belirleyin. Örneklerin bir kısmını ayar yapmak için kullanın ve kalanında sonucu ölçün. Aynı sürümler üzerinde küçük model ile derin modeli karşılaştırın.

Yerel bir JSONL dosyasında her satıra bir API yanıtı ve yanına kriter kimlikleriyle `"judges": {"technical": 82, "demo": 71}` alanını koyun. Dosyayı repoya eklemeyin. `pnpm review:pilot 300 30 /path/to/pilot.jsonl` ağ çağrısı yapmadan rapor hash'ini kontrol eder, model ve inceleme türü başına şu ölçümleri üretir.

- Eşleşen jüri notu sayısı ve bu notlarla ortalama mutlak puan farkı. Doğrulanamayan kriterler bu ortalamaya girmez. Eksik kanıt oranını mutlaka yanında okuyun.
- Modelin en az 80, jürinin 50 altı verdiği belirgin anlaşmazlık sayısı. Her birinin alıntısını elle kontrol edin.
- Başarılı rapor başına yaklaşık maliyet ve o aşamanın etkinlik bütçesi. Başarısız ücretli çağrıları sağlayıcı faturasıyla ayrıca kontrol edin.

Küçük modele geçişi jüri üyelerinin kendi aralarındaki puan farkı ve kabul ettikleri eksik kanıt oranıyla karşılaştırarak kararlaştırın. İlk 20 projede gecikme, 429/503 oranı ve gerçek token dağılımını da ölçün. Beş paralel işte kaba süre tahmini her tur için proje sayısı × ortalama süre / 5. Yerel sentetik testler ücretli modelin doğruluğunu veya gerçek servis gecikmesini ölçmez.
