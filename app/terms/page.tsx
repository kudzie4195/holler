import type { Metadata } from 'next';
import Link from 'next/link';
import { DocPage, DocSection } from '@/components/doc-page';
import { COMPANY } from '@/lib/legal/company';
import { TERMS_UPDATED, Support, supportAddress, termsUpdatedWithClause } from '@/lib/legal/pages';
import { PUBLIC_PRICES } from '@/lib/plan/public-prices';
import { hardeningEnabled } from '@/lib/hardening/switch';

export const metadata: Metadata = {
  title: 'Terms',
  description: 'The plain-language agreement for using Holler on the web: plans and renewal, rules, resident requests, public records and disputes.',
  alternates: { canonical: '/terms' },
};

export default function TermsPage() {
  const support = supportAddress();
  const { solo, pro } = PUBLIC_PRICES.plans;
  return (
    <DocPage
      title="Terms"
      intro="This is the agreement between you and the company that runs Holler. It is written to be read. Using Holler means you accept it."
      updated={hardeningEnabled() ? termsUpdatedWithClause() : TERMS_UPDATED}
    >
      <DocSection title="Who we are">
        <p>
          Holler is run by {COMPANY.legalName}, {COMPANY.entity}. Our mailing address is {COMPANY.addressLine}. In these
          terms, &quot;we&quot; and &quot;us&quot; mean {COMPANY.legalName}. &quot;You&quot; means the person or business
          using Holler. These terms cover {COMPANY.site}.
        </p>
      </DocSection>

      <DocSection title="Who can use Holler">
        <ul>
          <li>You must be 18 or older.</li>
          <li>Holler is for people and businesses in the United States.</li>
          <li>
            You may use it to find work for a business you own or work for. You may also use it to post a request for work
            at your own home or property.
          </li>
          <li>If you sign up for a business, you confirm that you are allowed to accept these terms for it.</li>
          <li>
            You confirm that you are not in a country under a US government embargo, and that you are not on a US government
            list of barred people.
          </li>
        </ul>
      </DocSection>

      <DocSection title="Your account">
        <ul>
          <li>Use a real email address and keep it up to date. We send account and billing notices there.</li>
          <li>Keep your password private. You are responsible for what happens under your account.</li>
          <li>One account per business. Do not share your login.</li>
          <li>Tell us right away if you think someone else got into your account.</li>
        </ul>
      </DocSection>

      <DocSection title="What Holler is, and what it is not">
        <p>
          Holler reads public records and sends you a short alert when something matches your trades and your area. It
          also passes on service requests that residents post. You decide what to do with each one.
        </p>
        <ul>
          <li>Holler does not promise you any job, customer or income.</li>
          <li>
            An alert from a public record shows that something happened. It is not a lead or a customer request. It does not
            mean anyone wants work, or that a job is still open.
          </li>
          <li>
            Holler does not post anywhere for you. It sends a reply to a resident only when you write that reply and send
            it.
          </li>
          <li>
            <strong>Holler is not an emergency or weather-safety service.</strong> Alerts can be late, wrong or missing.
            Never use Holler to decide if you or anyone else is safe. Follow official warnings from the National Weather
            Service and local officials. In an emergency, call 911.
          </li>
          <li>Nothing on Holler is legal, tax, insurance, safety or other professional advice.</li>
          <li>Reply drafts written by AI are only suggestions. Read and fix a draft before you send it. What you send is up to you.</li>
          <li>
            An AI model sorts records by trade and writes the short note on some alerts about why a record may matter. The
            sorting and the notes are guesses from the public record. They can be wrong. Check the record itself.
          </li>
        </ul>
      </DocSection>

      <DocSection title="Plans and prices">
        <p>Holler has two paid plans. Prices are in US dollars.</p>
        <ul>
          <li>
            {solo.name}: {solo.monthly.displayLong}, or {solo.annual.displayLong}.
          </li>
          <li>
            {pro.name}: {pro.monthly.displayLong}, or {pro.annual.displayLong}.
          </li>
        </ul>
        <p>
          {pro.name} covers more service areas and more trades, and adds keyword watches. The{' '}
          <Link href="/pricing">pricing page</Link> lists what each plan includes.
        </p>
      </DocSection>

      <DocSection title="Free trial">
        <ul>
          <li>A new account gets a {PUBLIC_PRICES.trialPhrase}. No card is needed to start.</li>
          <li>The trial has the same limits as {solo.name}.</li>
          <li>Each person gets one free trial. Deleting an account and signing up again does not start a new one.</li>
          <li>When the trial ends, your feed locks unless you subscribe. We never charge you just because a trial ended.</li>
          <li>If you subscribe on the website during your trial, your first charge comes when the trial ends.</li>
        </ul>
      </DocSection>

      <DocSection title="Automatic renewal">
        <p>
          <strong>Your plan renews automatically until you cancel.</strong> When you subscribe on the website, you allow us to
          charge the card you gave Stripe, our payment company, at the start of each billing period. That is every month on a
          monthly plan and every year on a yearly plan. Each charge is the plan price at that time.
        </p>
        <p>
          <strong>How to cancel on the website.</strong> Go to Settings and choose Manage billing. That opens Stripe&apos;s
          billing page, where you can cancel online. Cancelling stops the next charge. Your plan stays on until the end of the
          period you already paid for.
        </p>
        <p>
          <strong>Price changes.</strong> If we change a price, we will email you at least 30 days before the new price
          applies to you. You can cancel before then. If you do not cancel, the new price starts at your next renewal.
        </p>
        <p>
          <strong>Failed payments.</strong> If a charge fails, Stripe may try again. Alerts can stop until a
          payment goes through.
        </p>
      </DocSection>

      <DocSection title="Changing plans">
        <p>
          On the website, you can switch between {solo.name} and {pro.name} in Settings. Stripe prorates the change. That means the price difference counts
          only for the rest of your current billing period. Moving up to Pro, you pay that difference right away. If the payment
          fails, your plan does not change. Moving down to {solo.name}, the difference becomes a credit on your next bill. Your
          billing period stays monthly or yearly, as it was.
        </p>
        <p>
          Moving from {pro.name} to {solo.name}? Your extra service areas, any trades beyond {solo.limits.trades} and your
          keyword watches stop being used. They stay saved. Move back to {pro.name} and they work again.
        </p>
      </DocSection>

      <DocSection title="Refunds">
        <p>
          Payments are final. We do not refund or credit part of a month or year, except where the law requires it or a
          plan change is prorated. If you delete your account, we cancel your website subscription at once and do not refund
          the rest of that period. Think you were charged by mistake? Write to <Support support={support} /> and we will look
          into it.
        </p>
      </DocSection>

      <DocSection title="Rules for businesses">
        <ul>
          <li>Be honest about who you are. Use your real business name. Never pretend to be a customer, a neighbor or an official.</li>
          <li>
            Follow the law every time you contact anyone. That includes anti-spam law (CAN-SPAM), the Telephone Consumer
            Protection Act, the National Do Not Call Registry, state do-not-call and telemarketing laws, and local rules
            for door-to-door sales.
          </li>
          <li>Hold every license, permit, registration and insurance policy your work requires.</li>
          <li>Do not harass, threaten or pressure anyone. If someone asks you to stop contacting them, stop.</li>
          <li>
            That includes the people a public record names, and the people at an address a record shows. A record is not an
            invitation. Respect no-soliciting signs, do-not-knock lists and local rules on door-to-door sales.
          </li>
          <li>
            Do not scrape, crawl, copy in bulk, resell or export Holler&apos;s pages, alerts or data. Do not build a list
            or database from them.
          </li>
          <li>Do not try to break, overload or get around Holler&apos;s limits or security, or copy its code.</li>
          <li>Do not post or send anything unlawful, false or harmful.</li>
        </ul>
        <p>
          <strong>Not for credit, insurance, jobs or housing.</strong> Holler is not a consumer reporting agency under the
          Fair Credit Reporting Act, and nothing on Holler is a consumer report. Do not use Holler to decide whether anyone
          is eligible for credit, insurance, employment, housing or any similar purpose.
        </p>
      </DocSection>

      <DocSection title="Resident service requests">
        <p>
          Anyone 18 or older can ask local businesses for help at <Link href="/request">the request page</Link>. Here is
          what happens.
        </p>
        <ul>
          <li>
            You give us the trade, your ZIP code, a short description and your email address, and you tick a box to agree.
            We email you a link. Open it and press the button to confirm. Nothing is public before that.
          </li>
          <li>A request you never confirm is deleted after 7 days.</li>
          <li>
            Once you confirm, public Holler pages show only the trade and your city. Your description is never on a public
            page.
          </li>
          <li>
            We send the trade, your city and up to 140 characters of your description to businesses near you that do that
            work. They see it in their Holler feed and alert email.
          </li>
          <li>
            Before businesses see the description, a filter removes phone numbers, email addresses, links, street addresses
            and names. The filter is automatic and can miss things. Leave them out yourself.
          </li>
          <li>We email a copy of each confirmed request to our support inbox, so we can remove one that breaks these rules.</li>
          <li>
            We never show your email address to a business or on a page. Businesses reply through Holler, and their replies
            reach you by email with the business name, its city and its reply. If you answer a business, you are writing to
            them directly. They see your address and what you write, and nothing else.
          </li>
          <li>Up to 5 businesses can reply. A request stays open for 14 days.</li>
          <li>
            You can close your request any time. Open the close link in the email we send when it goes live, or in any reply
            we forward, and press the button.
          </li>
          <li>
            When a request ends, because you closed it, we removed it or 14 days passed, it leaves public pages within about 15
            minutes.
          </li>
        </ul>
        <p>Do not post:</p>
        <ul>
          <li>Other people&apos;s personal information, such as a neighbor&apos;s name, address or phone number.</li>
          <li>Anything unlawful, false, hateful or abusive.</li>
          <li>
            Emergencies. If anyone is in danger, or there is a fire, a gas leak or flooding, call 911 or your utility now.
          </li>
          <li>Ads, or requests made up by a business to find work.</li>
        </ul>
        <p>
          You still own your request. You give us a free, worldwide license to store it, show its trade and city on our
          pages, send it to businesses, and edit it to remove personal details or fit our format. This license lasts until
          the request ends, plus any time we need to keep copies to meet the law. Our Privacy Policy says when we delete your
          email address and description. After that we keep only the trade, ZIP code, city and dates.
        </p>
        <p>
          <strong>We do not check businesses.</strong> Holler does not vet, license-check, insure, recommend or guarantee
          any business. Before you hire anyone, check their license, insurance and references yourself, and get a written
          quote.
        </p>
        <p>
          Holler is not a party to any deal between a resident and a business, and takes no fee from any job. Prices,
          payment, work quality and warranties are between you and the business. We may remove any request or reply at any
          time.
        </p>
      </DocSection>

      <DocSection title="Public records on Holler">
        <p>
          Most of what Holler shows comes from government open data. That includes weather alerts, storm reports, disaster
          declarations, earthquakes, airport delays and federal awards. It also includes city permits, 311 requests,
          inspections, code violations, new business licenses and permitted events.
        </p>
        <ul>
          <li>The agency that publishes a record is its source. Records can be late, incomplete or wrong.</li>
          <li>Holler is not affiliated with or endorsed by any government agency.</li>
          <li>
            Records can show a street block and business names, as the agency published them. A filter removes phone
            numbers, email addresses and personal names from free text. It can miss things.
          </li>
        </ul>
        <p>
          <strong>Corrections and removal.</strong> If a record on Holler is about you and is wrong, or you want it taken
          down, write to <Support support={support} /> with the link to the page. We will review it and fix or remove it
          where that is fair. We cannot change the agency&apos;s own record. For that, contact the agency.
        </p>
      </DocSection>

      <DocSection title="What you give us">
        <p>
          You own what you give us, such as your business details, your replies and your requests. You give us permission
          to store, copy, process and show it as needed to run Holler, as these terms and our{' '}
          <Link href="/privacy">Privacy Policy</Link> describe. You promise that you have the right to share it and that it
          breaks no law. If you send us ideas or feedback, we may use them without paying you.
        </p>
        {/* Round 23: the data-use consent. The box at sign-up is optional and unticked; this says what ticking it allows. */}
        <p>
          At sign-up there is an optional box, unticked, about your answers to alerts. If you tick it, you let us add your taps
          and any job amount you enter to combined statistics by trade, record type, area and week, and you let us publish,
          share, license or sell those combined statistics. They never contain your name, business, email, phone or street
          address, and we do not publish a group smaller than 10 members. We never sell or share your answers on their own.
          You can untick the box in Settings at any time, and we stop adding your answers from that day. Nothing about your
          plan or your alerts depends on this box. See our <Link href="/privacy">Privacy Policy</Link> for the detail.
        </p>
      </DocSection>

      <DocSection title="Our content and trademarks">
        <p>
          Holler&apos;s software, design and text, and the way we gather and present records, belong to us or the people
          who license them to us. The name Holler and our logo are our trademarks. While your account is in good standing,
          you may use Holler for its normal purpose. You may link to our public pages. You may not copy them in bulk.
        </p>
      </DocSection>

      {/* Round 50 (HOLLER_HARDENING_ENABLED): the no-copying clause, in English and Spanish. Off, this section is not rendered. */}
      {hardeningEnabled() ? (
        <DocSection title="Copying, scraping and republishing">
          <ul>
            <li>You may read Holler&apos;s public pages, link to them and quote a few lines with a link back to the page.</li>
            <li>
              Do not use a bot, script or service to collect Holler&apos;s records, counts or pages in bulk. Search engines and AI
              assistants that follow our robots.txt may index our pages to show them in results and answers, with a link back.
            </li>
            <li>
              Do not copy, republish or sell Holler&apos;s pages, records, counts or lists in bulk, on a website, in an app, in a
              dataset or anywhere else. Rewording them does not make it allowed.
            </li>
            <li>
              Do not get around our limits, for example by spreading requests over many addresses, and do not use an account to pull
              data into another service.
            </li>
            <li>
              Members may copy, print or save individual records for their own business, for example a note about a job, a list for
              the day or a door hanger. That is normal use, not bulk copying.
            </li>
          </ul>
          <p>
            Our pages carry hidden markers so we can recognize copies. If we find Holler&apos;s pages or data copied, we may block
            access and take legal action. The public records themselves belong to the agencies that publish them, and you can get
            them from those agencies. These terms protect how Holler selects, arranges and words them.
          </p>
          <div lang="es" className="flex flex-col gap-3">
            <p>
              <strong>En español.</strong> Puede leer las páginas públicas de Holler, enlazarlas y citar unas pocas líneas con un
              enlace a la página. No use robots, programas ni servicios para sacar registros, cifras o páginas de Holler en grandes
              cantidades. Los buscadores y los asistentes de IA que respetan nuestro robots.txt pueden indexar nuestras páginas para
              mostrarlas en sus resultados y respuestas, con un enlace a la página.
            </p>
            <p>
              No copie, no vuelva a publicar y no venda en grandes cantidades las páginas, los registros, las cifras o las listas de
              Holler, ni en un sitio web, ni en una aplicación, ni en un conjunto de datos. Cambiar las palabras no lo permite. No
              intente saltarse nuestros límites, por ejemplo repartiendo solicitudes entre muchas direcciones, y no use una cuenta para
              pasar datos a otro servicio. Los miembros pueden copiar, imprimir o guardar registros sueltos para su propio negocio, por
              ejemplo una nota sobre un trabajo, una lista para el día o un aviso para la puerta. Eso es uso normal, no copia masiva.
            </p>
            <p>
              Nuestras páginas llevan marcas ocultas para reconocer copias. Si encontramos copiadas las páginas o los datos de Holler,
              podemos bloquear el acceso y tomar acciones legales. Los registros públicos pertenecen a las agencias que los publican, y
              usted puede obtenerlos de ellas. Estos términos protegen cómo Holler los elige, los ordena y los redacta.
            </p>
          </div>
        </DocSection>
      ) : null}

      <DocSection title="Other companies' services">
        <p>
          Holler runs on services from other companies. Stripe takes payments on the website. Supabase runs accounts and data, Vercel hosts the site and
          its AI Gateway, and Resend sends email. An AI model from Anthropic sorts records, writes alert notes and drafts replies.
          Their terms can also apply to you. For example, Stripe&apos;s
          terms apply when you pay on the website. Links to
          agency sites and other sites are for your convenience. We do not control those sites.
        </p>
      </DocSection>

      <DocSection title="Copyright complaints">
        <p>
          If you believe something on Holler infringes your copyright, send a notice to <Support support={support} />, or
          by mail to {COMPANY.legalName}, Attn: Copyright, {COMPANY.addressLine}. Please include:
        </p>
        <ul>
          <li>Your name, address, phone number and email.</li>
          <li>The work you believe was copied.</li>
          <li>The link to the material on Holler.</li>
          <li>A statement that you believe in good faith the use is not allowed by the owner, its agent or the law.</li>
          <li>
            A statement, under penalty of perjury, that your notice is accurate and that you own the copyright or may act for
            the owner.
          </li>
          <li>Your physical or electronic signature.</li>
        </ul>
        <p>We may remove the material. We close the accounts of repeat infringers.</p>
      </DocSection>

      <DocSection title="Suspension and ending your account">
        <ul>
          <li>
            You can stop using Holler any time. Delete your account in Settings, on the website. That also
            cancels a website subscription at once. Our{' '}
            <Link href="/delete-account">delete account page</Link> has the steps.
          </li>
          <li>
            We may suspend or close an account, or remove content, if you break these terms or the law, put others at
            risk, or do not pay. Where the law allows and it is safe, we will tell you why.
          </li>
          <li>If we close your account when you did nothing wrong, we will refund the unused part of any period you paid for.</li>
          <li>Parts of these terms that by nature should last after an account ends will keep applying. Examples are payment, disclaimers, limits of liability and disputes.</li>
        </ul>
      </DocSection>

      <DocSection title="Disclaimers">
        <p>
          <strong>Holler is provided &quot;as is&quot; and &quot;as available.&quot;</strong> To the fullest extent the
          law allows, we make no warranties of any kind, express or implied. That includes any implied warranty of
          merchantability, fitness for a particular purpose, title and non-infringement.
        </p>
        <p>
          We do not promise that Holler or its records will be accurate, complete, on time, secure or always available. We
          do not promise that alerts will reach you, or that you will get work. We are not responsible for what any business
          or resident does, says or fails to do. That includes any job between them.
        </p>
      </DocSection>

      <DocSection title="Limit of liability">
        <p>
          <strong>To the fullest extent the law allows, we are not liable for indirect, incidental, special, consequential,
          exemplary or punitive damages.</strong> That includes lost profits, lost income, lost jobs and lost data, even if
          we were told they might happen.
        </p>
        <p>
          <strong>
            Our total liability for all claims about Holler or these terms is capped at the greater of what you paid Holler
            in the 12 months before the claim, or $100.
          </strong>
        </p>
        <p>
          Some states do not allow some of these limits, so some may not apply to you. Nothing in these terms limits
          liability that the law does not let us limit.
        </p>
      </DocSection>

      <DocSection title="You cover costs caused by your misuse">
        <p>
          This applies if you use Holler for a business. You will defend us, and pay the claims, losses, fines and
          reasonable legal fees that others bring against us, our officers, staff and contractors, when they come from your
          misuse of Holler. That covers your contact with any person, your work, your content, and any breach of these
          terms or the law. We will tell you about such a claim. We may join the defense with our own lawyer.
        </p>
      </DocSection>

      <DocSection title="Disputes">
        <ul>
          <li>
            <strong>Talk to us first.</strong> Before you file a claim, write to <Support support={support} />. Say what
            went wrong and what you want. Give us 30 days to fix it. We will do the same before we bring a claim against
            you.
          </li>
          <li>
            <strong>Governing law.</strong> These terms are governed by the laws of the State of {COMPANY.governingLaw},
            without its rules on choosing another state&apos;s law, and by US federal law where it applies.
          </li>
          <li>
            <strong>Where disputes go.</strong> Any lawsuit about Holler or these terms must be brought only in the state
            courts for Cobb County, Georgia, or in the federal court for that area (the US District Court for the Northern
            District of Georgia). You and we agree to those courts. Either of us may use small claims court instead if the
            claim qualifies.
          </li>
          <li>
            <strong>One person at a time.</strong> Where the law allows, claims are brought individually. They are not
            brought as a class action or any other group or representative action.
          </li>
          <li>
            <strong>One year to file.</strong> Where the law allows, a claim must be filed within one year after it arose.
            After that, it is barred.
          </li>
        </ul>
      </DocSection>

      <DocSection title="Changes to these terms">
        <p>
          We may update these terms. The date at the top shows the current version. If a change is material, we will
          email account holders before it takes effect. If you keep using Holler after that, you accept the new terms. If
          you do not agree, stop using Holler and delete your account. A change never applies to a dispute that started
          before it.
        </p>
      </DocSection>

      <DocSection title="The rest of the agreement">
        <ul>
          <li>These terms and our Privacy Policy are the whole agreement between you and us about Holler.</li>
          <li>If a court finds part of these terms cannot be enforced, the rest still applies. That part is enforced as far as the law allows.</li>
          <li>If we do not enforce a right right away, we have not given it up.</li>
          <li>
            You may not transfer your account or these terms without our written OK. We may transfer them in a merger, sale
            or reorganization.
          </li>
          <li>We send notices to your account email. Send yours to the email or mailing address below.</li>
        </ul>
      </DocSection>

      <DocSection title="Contact">
        <p>
          Email: <Support support={support} />.
        </p>
        <address className="not-italic">
          {COMPANY.legalName}
          {COMPANY.addressLines.map((l) => (
            <span key={l}>
              <br />
              {l}
            </span>
          ))}
        </address>
      </DocSection>
    </DocPage>
  );
}
