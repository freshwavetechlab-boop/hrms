import { useId } from 'react'
import type { ArtworkName } from '../../theme/workspaceIcons'
import './ModuleArtwork.css'

const colors = {
  blue: ['#71deff', '#087ced', '#1242bc'],
  navy: ['#618cca', '#23487e', '#132650'],
  teal: ['#6ff8df', '#00aba3', '#04717f'],
  green: ['#b1f885', '#2cc98c', '#04845c'],
  purple: ['#cdb3ff', '#8658ef', '#5626b8'],
  coral: ['#ffb184', '#ff6659', '#c92e50'],
  gold: ['#fff49c', '#ffbd39', '#ed7711'],
  paper: ['#fff', '#f6faff', '#bbd7f6'],
  skin: ['#ffe6c6', '#ffbd87', '#e88f5f'],
}
type Paint = (name: keyof typeof colors) => string

function person(paint: Paint, shirt: keyof typeof colors, hair: string) {
  return <>
    <path d="M-26 30Q-25 12 -10 10H10Q25 12 26 30Q26 41 0 41T-26 30" fill={paint(shirt)} />
    <path d="M-9 10L0 20L9 10" fill="#ffffffcd" />
    <circle cy="-5" r="17" fill={paint('skin')} />
    <path d="M-16 0Q-25 -24 -1 -24Q21 -24 16 0L11 -12Q0 -6 -11 -10Z" fill={hair} />
  </>
}

function rupee(paint: Paint, x: number, y: number, r = 24) {
  return <g transform={`translate(${x} ${y}) scale(${r / 24})`}>
    <circle cy="2" r="24" fill="#c67510" />
    <circle r="24" fill={paint('gold')} stroke="#fff2b6" strokeWidth="2" />
    <path d="M-9 -11H9M-9 -4H9M-6 -11C7 -11 7 3 -6 3H-8L4 14" fill="none" stroke="#7d4010" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
  </g>
}

function illustration(icon: ArtworkName, paint: Paint) {
  const blue = paint('blue'), navy = paint('navy'), gold = paint('gold'), paper = paint('paper')
  const purple = paint('purple'), green = paint('green'), teal = paint('teal'), coral = paint('coral')
  switch (icon) {
    case 'employeeId': return <>
      <rect x="7" y="18" width="114" height="82" rx="15" fill={blue} />
      <rect x="12" y="35" width="104" height="59" rx="9" fill={paper}/>
      <path d="M47 25H81" stroke="white" strokeWidth="7" strokeLinecap="round"/>
      <g className="art-float"><g transform="translate(40 59) scale(.81)">{person(paint,'teal',navy)}</g></g>
      <path d="M72 53H102M72 68H97M72 82H86" stroke="#4774ac" strokeWidth="7" strokeLinecap="round"/>
    </>
    case 'employeeKey': return <g className="art-float">
      <path d="M53 67L110 15M93 31L112 48M77 46L90 60" stroke={gold} strokeWidth="17" strokeLinecap="round"/>
      <circle cx="39" cy="77" r="23" fill="none" stroke={gold} strokeWidth="16"/>
    </g>
    case 'activate':
    case 'deactivate': return <>
      <circle cx="64" cy="56" r="48" fill={icon === 'activate' ? green : coral}/>
      <path className="art-float" d={icon === 'activate' ? 'M40 57L56 74L88 37' : 'M51 35V77M77 35V77'} stroke="white" strokeWidth="12" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
    </>
    case 'resign': return <>
      <path d="M14 96V10H82V96" fill={navy}/><path d="M14 10L59 23V105L14 96Z" fill={coral}/>
      <circle cx="46" cy="64" r="5" fill="white"/>
      <path className="art-slide" d="M63 55H107M89 37L107 55L89 73" stroke={gold} strokeWidth="11" fill="none" strokeLinecap="round"/>
    </>
    case 'salaryWallet': return <>
      <rect x="9" y="26" width="104" height="74" rx="15" fill={navy}/>
      <g className="art-float">{rupee(paint,73,38,31)}</g>
      <path fill={green} d="M9 43Q9 58 30 58H113V91Q113 103 100 103H24Q9 103 9 86Z"/>
      <rect x="75" y="64" width="45" height="25" rx="11" fill={teal}/><circle cx="89" cy="76" r="6" fill="white"/>
    </>
    case 'employeeCards': return <>
      <rect x="30" y="13" width="85" height="77" rx="12" fill={purple} transform="rotate(9 73 52)"/>
      <g className="art-float"><rect x="12" y="26" width="83" height="76" rx="13" fill={blue}/>
        <circle cx="52" cy="49" r="12" fill="white"/><path d="M31 78Q52 47 73 78Z" fill={paper}/><path d="M30 89H74" stroke="white" strokeWidth="6"/></g>
    </>
    case 'employeeTable': return <>
      <rect x="9" y="12" width="110" height="88" rx="10" fill={teal}/>
      <path d="M13 38H115M13 60H115M13 81H115M40 38V97" stroke="white" strokeWidth="6"/>
      <rect x="49" y="47" width="56" height="7" rx="3" fill="#fff" className="art-slide"/>
    </>
    case 'employeeAdd':
    case 'profilePlus': return <>
      {icon === 'employeeAdd' ? <g transform="translate(51 46) scale(1.4)">{person(paint,'blue', navy)}</g>
        : <><rect x="18" y="7" width="79" height="94" rx="10" fill={blue}/><path d="M31 31H83M31 50H69M31 69H55" stroke="white" strokeWidth="8"/></>}
      <g className="art-float"><circle cx="93" cy="76" r="29" fill={green} stroke="white" strokeWidth="4"/>
        <path d="M93 61V91M78 76H108" stroke="white" strokeWidth="8" strokeLinecap="round"/></g>
    </>
    case 'jobBag': return <>
      <path d="M45 32V17Q45 12 52 12H76Q83 12 83 17V32" fill="none" stroke={navy} strokeWidth="10"/>
      <rect x="9" y="28" width="110" height="73" rx="12" fill={navy}/>
      <path d="M9 49Q65 80 119 49V39Q119 28 108 28H20Q9 28 9 39Z" fill={blue}/>
      <rect className="art-float" x="52" y="55" width="24" height="23" rx="5" fill={gold}/>
    </>
    case 'calendarCheck': return <>
      <rect x="12" y="16" width="104" height="86" rx="14" fill={purple}/>
      <rect x="17" y="41" width="94" height="56" rx="8" fill={paper}/>
      <path d="M38 10V28M90 10V28" stroke={navy} strokeLinecap="round" strokeWidth="11"/>
      <path d="M37 66L56 82L90 53" className="art-float" fill="none" stroke={teal} strokeWidth="12" strokeLinecap="round" strokeLinejoin="round"/>
    </>
    case 'handset': return <>
      <path d="M13 28Q16 12 36 13L50 39Q54 46 40 54Q48 70 67 77Q74 62 82 66L109 80Q110 100 91 103C54 107 10 64 13 28Z" fill={green}/>
      <path className="art-float" d="M67 12Q108 14 113 54M67 31Q90 33 93 54" stroke={blue} strokeWidth="10" strokeLinecap="round" fill="none"/>
    </>
    case 'emailAt': return <>
      <circle cx="64" cy="56" r="49" fill={blue}/>
      <path className="art-float" d="M80 38L76 62C72 78 98 70 97 49C96 13 33 13 31 57Q31 95 78 89M78 49C78 33 50 33 48 56C46 78 73 76 77 55" fill="none" stroke="white" strokeWidth="8" strokeLinecap="round"/>
    </>
    case 'mobile': return <>
      <rect x="31" y="5" width="66" height="103" rx="15" fill={navy}/>
      <rect x="37" y="11" width="54" height="89" rx="10" fill={teal}/>
      <path d="M54 15H74M57 93H71" stroke="white" strokeWidth="5" strokeLinecap="round"/>
      <path className="art-float" d="M45 53H54L60 38L68 68L74 53H84" stroke="white" strokeWidth="6" fill="none"/>
    </>
    case 'address': return <>
      <rect x="25" y="43" width="79" height="59" rx="8" fill={gold}/>
      <path d="M12 53L64 12L116 53" fill="#ffdd91" stroke={coral} strokeWidth="14" strokeLinejoin="round" strokeLinecap="round"/>
      <path d="M46 102V70Q64 56 82 70V102" fill={navy}/><circle className="art-float" cx="64" cy="44" r="10" fill={paper}/>
    </>
    case 'smsChat': return <>
      <path fill={purple} d="M11 37Q11 13 38 13H90Q117 13 117 37V62Q117 86 92 86H56L29 105V85Q11 82 11 62Z"/>
      {[41,64,87].map(x => <circle className="art-bar" key={x} cx={x} cy="50" r="8" fill="white"/>)}
    </>
    case 'chatPhone': return <>
      <path d="M16 104L23 78A48 48 0 1 1 42 96Z" fill={green}/>
      <path className="art-float" d="M40 36L50 27L61 44L54 53Q60 64 70 66L78 58L95 69L87 79C71 88 33 54 40 36Z" fill="white"/>
    </>
    case 'mailFilter': return <>
      <path d="M10 20H118L76 62V90L53 103V62Z" fill={purple}/>
      <rect className="art-float" x="8" y="13" width="112" height="14" rx="7" fill={blue}/>
    </>
    case 'mailRefresh': return <g className="art-turn">
      <path d="M20 55A44 44 0 0 1 100 31M108 57A44 44 0 0 1 28 81" fill="none" stroke={teal} strokeWidth="15"/>
      <path fill={blue} d="M110 6L111 48L70 39ZM18 106L17 64L58 73Z"/>
    </g>
    case 'Inbox': return <>
      <rect x="10" y="45" width="108" height="56" rx="12" fill={navy}/>
      <g className="art-float"><rect x="25" y="11" width="78" height="61" rx="9" fill={paper} stroke="#479afb" strokeWidth="5"/>
        <path d="M64 23V57M46 42L64 59L82 42" fill="none" stroke={blue} strokeWidth="9" strokeLinecap="round"/></g>
      <path d="M9 59H40Q64 92 88 59H119V90Q119 103 107 103H21Q9 103 9 90Z" fill={blue}/>
    </>
    case 'Sent': return <g className="art-fly">
      <path d="M6 50L115 12L89 103L52 75L32 95L35 65Z" fill={teal}/>
      <path d="M35 65L115 12L52 75L32 95Z" fill={navy}/><path d="M6 50L115 12L35 65Z" fill={blue}/>
    </g>
    case 'Outbox': return <>
      <rect x="8" y="17" width="95" height="73" rx="13" fill={gold}/>
      <path d="M13 27L55 57L98 27" fill="none" stroke="#fff5d3" strokeWidth="8"/>
      <circle cx="88" cy="74" r="30" fill={paper} stroke="#da7620" strokeWidth="6"/>
      <path className="art-turn" d="M88 56V74L101 82" stroke="#994117" strokeWidth="7" strokeLinecap="round" fill="none"/>
    </>
    case 'Drafts': return <>
      <rect x="19" y="9" width="75" height="94" rx="11" fill={paper} stroke="#85adcd" strokeWidth="5"/>
      <path d="M32 30H77M32 48H61M32 66H48" stroke="#6990c4" strokeWidth="7"/>
      <g className="art-float"><path fill={purple} d="M55 95L60 71L102 21Q112 13 121 37L79 86Z"/><path fill={navy} d="M55 95L60 71L79 86Z"/></g>
    </>
    case 'Archived': return <>
      <rect x="18" y="29" width="92" height="72" rx="10" fill={teal}/>
      <rect className="art-float" x="9" y="13" width="110" height="27" rx="8" fill={navy}/>
      <rect x="37" y="52" width="54" height="24" rx="5" fill={paper}/><path d="M48 64H80" stroke="#376882" strokeWidth="6"/>
    </>
    case 'mailSearch': return <>
      <rect x="12" y="16" width="92" height="76" rx="12" fill={paper} stroke="#98c6f0" strokeWidth="3"/>
      {[32,49,66].map(y => <path key={y} d={`M28 ${y}H77`} stroke="#9dc2ea" strokeWidth="6" strokeLinecap="round"/>)}
      <g className="art-scan"><path d="M92 78L112 99" stroke={navy} strokeWidth="13" strokeLinecap="round"/>
        <circle cx="77" cy="62" r="24" fill="#c9faffaa" stroke={blue} strokeWidth="8"/></g>
    </>
    case 'mailRead': return <>
      <path d="M10 46L64 9L118 46V98H10Z" fill={navy}/>
      <g className="art-float"><rect x="24" y="19" width="80" height="70" rx="9" fill={paper}/>
        <path d="M40 36H86M40 49H72" stroke="#90b6dc" strokeWidth="6" strokeLinecap="round"/></g>
      <path d="M10 46L64 75L118 46V94Q118 103 108 103H20Q10 103 10 94Z" fill={blue}/>
      <path d="M15 101L64 70L113 101Z" fill="#61c3ff"/>
    </>
    case 'mailPreview': return <>
      <path d="M5 56Q64 -25 123 56Q64 137 5 56" fill={blue}/>
      <circle cx="64" cy="56" r="30" fill="white"/><circle className="art-slide" cx="60" cy="56" r="17" fill={navy}/>
    </>
    case 'contactCall':
    case 'contactMessage':
    case 'managerMessage': return <>
      <path d="M27 11H80Q102 11 102 33V59Q102 80 80 80H48L20 99L23 79Q6 76 6 58V33Q6 11 27 11" fill={icon === 'managerMessage' ? coral : green} />
      <path d="M14 38Q14 18 32 18H76Q93 18 94 31Q61 21 14 38" fill="#fff" opacity=".43" />
      {[29, 52, 75].map(x => <circle className="art-bar" key={x} cx={x} cy="44" r="7" fill="white" />)}
      <g className="art-float">
        <circle cx="94" cy="80" r="30" fill={blue} stroke="white" strokeWidth="4" />
        {icon === 'contactCall'
          ? <path fill="white" d="M78 66Q80 62 86 62L92 73L87 78Q90 86 99 89L104 84L114 90Q114 99 106 99Q89 97 80 81Q75 72 78 66" />
          : <><circle cx="94" cy="73" r="9" fill={paper} /><path d="M77 97Q77 84 94 84Q111 84 111 97Z" fill={paper}/></>}
      </g>
    </>
    case 'support': return <>
      <path d="M20 69V52a44 44 0 0 1 88 0v18" stroke={navy} strokeWidth="13" fill="none" />
      <path d="M108 71Q110 103 77 102" stroke={navy} strokeWidth="8" fill="none" />
      <rect x="5" y="48" width="25" height="41" rx="11" fill={blue} />
      <rect x="98" y="48" width="25" height="41" rx="11" fill={blue} />
      <rect x="56" y="95" width="26" height="15" rx="7" fill={gold} />
      <g className="art-float">
        <path d="M47 35H81Q94 35 94 49V65Q94 78 81 78H62L43 90V78Q34 76 34 65V48Q34 35 47 35" fill={teal} />
        {[48,64,80].map(x => <circle key={x} cx={x} cy="57" r="5" fill="white" className="art-bar" />)}
      </g>
    </>
    case 'avatar': return <>
      <circle cx="64" cy="56" r="55" fill={blue} />
      <path d="M20 89Q64 51 108 89Q64 133 20 89" fill={navy} />
      <path d="M43 76L64 103L85 76" fill={paper} />
      <g className="art-float">
        <ellipse cx="64" cy="49" rx="34" ry="37" fill={paint('skin')} />
        <path d="M31 54Q17 8 53 9Q73 -1 89 12Q108 23 97 53L88 32Q68 40 44 31Z" fill={navy} />
        <g className="art-blink" fill="#392428"><ellipse cx="51" cy="51" rx="4" ry="5"/><ellipse cx="77" cy="51" rx="4" ry="5"/></g>
        <path d="M55 65Q64 74 73 65" stroke="#963f33" strokeWidth="4" strokeLinecap="round" fill="none"/>
      </g>
    </>
    case 'pilot': return <>
      <path d="M64 11V38" stroke="#304381" strokeWidth="7" />
      <circle cx="64" cy="12" r="9" fill={gold}/>
      <rect x="5" y="48" width="118" height="29" rx="11" fill={purple}/>
      <rect x="15" y="26" width="98" height="73" rx="24" fill={blue}/>
      <rect x="22" y="33" width="84" height="54" rx="18" fill={navy}/>
      <path className="art-blink" d="M45 52V64M82 52V64" stroke="#94ffef" strokeWidth="10" strokeLinecap="round"/>
      <path d="M57 72Q64 79 71 72" stroke="white" strokeWidth="4" fill="none"/>
    </>
    case 'reminders': return <>
      <rect x="12" y="14" width="83" height="85" rx="14" fill={purple}/>
      <rect x="18" y="36" width="71" height="56" rx="6" fill={paper}/>
      <path d="M31 11V26M76 11V26" stroke="#183c76" strokeWidth="10" strokeLinecap="round"/>
      <path d="M28 52H66M28 69H47" stroke="#5580ce" strokeWidth="8" strokeLinecap="round"/>
      <g className="art-float">{rupee(paint,88,71,31)}</g>
    </>
    case 'building': return <>
      <rect x="10" y="21" width="107" height="73" rx="13" fill={teal}/>
      <rect x="16" y="28" width="95" height="59" rx="8" fill={paper}/>
      <g transform="translate(44 51) scale(.83)">{person(paint,'blue',navy)}</g>
      <path d="M78 46H100M78 63H91" stroke="#6287ba" strokeWidth="7" strokeLinecap="round"/>
      <rect className="art-float" x="49" y="10" width="30" height="21" rx="6" fill={gold}/>
    </>
    case 'dropdown': return <>
      <rect x="9" y="8" width="110" height="37" rx="9" fill={blue}/>
      <path d="M22 26H61M84 21L94 31L104 21" stroke="white" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
      <g className="art-float">
        <rect x="14" y="49" width="100" height="55" rx="10" fill={paper} stroke="#86b4ed" strokeWidth="3"/>
        <path d="M43 65H93M43 86H77" stroke="#396db1" strokeWidth="7" strokeLinecap="round"/>
        <circle cx="29" cy="65" r="6" fill={teal}/><circle cx="29" cy="86" r="6" fill={purple}/>
      </g>
    </>
    case 'paperclip': return <>
      <path fill={gold} d="M9 86V26Q9 15 20 15H48L60 29H104Q117 29 117 42V87Z"/>
      <path fill={paper} d="M20 38H108V81H20Z"/>
      <rect x="8" y="47" width="110" height="50" rx="11" fill={gold}/>
      <path className="art-float" d="M74 59V24C74 7 94 7 94 24V68C94 96 56 96 56 68V30" stroke="#4548a3" strokeWidth="9" strokeLinecap="round" fill="none"/>
    </>
    case 'travel': return <>
      <circle cx="61" cy="59" r="45" fill={blue}/>
      <path d="M22 39L41 33L56 48L48 67L32 69L28 54ZM76 86L84 69L100 72L90 86Z" fill={green}/>
      <path className="art-fly" d="M25 75L37 61L52 63L67 46L34 29L45 20L82 31L99 13Q121 1 111 23L95 42L105 80L95 90L78 57L61 73L63 88L53 99L44 80Z" stroke="#346599" strokeWidth="2" strokeLinejoin="round" fill={paper}/>
    </>
    case 'suitcase': return <>
      <rect x="43" y="10" width="42" height="37" rx="9" fill="none" stroke="#244168" strokeWidth="9"/>
      <rect x="9" y="29" width="110" height="67" rx="12" fill={gold}/>
      <path d="M33 29V96M94 29V96" stroke="#924c31" strokeWidth="10"/>
      <rect className="art-float" x="46" y="44" width="34" height="34" rx="7" fill={teal}/>
      <path d="M63 50V71M53 60H73" stroke="white" strokeWidth="6" strokeLinecap="round"/>
    </>
    case 'adjustments': return <>
      <path d="M17 25H110M17 56H110M17 87H110" stroke="#366395" strokeWidth="11" strokeLinecap="round"/>
      <circle className="art-slide" cx="35" cy="25" r="16" fill={teal}/>
      <circle className="art-slide art-reverse" cx="79" cy="56" r="16" fill={purple}/>
      <circle className="art-slide" cx="47" cy="87" r="16" fill={gold}/>
    </>
    case 'payBatch': return <>
      <g transform="rotate(-13 60 56)"><rect x="12" y="15" width="92" height="64" rx="10" fill={blue}/></g>
      <rect x="18" y="28" width="96" height="62" rx="10" fill={green}/>
      <rect x="28" y="37" width="76" height="44" rx="6" fill="none" stroke="#edfff4" strokeWidth="4"/>
      <g className="art-float">{rupee(paint,68,61,26)}</g>
    </>
    case 'run': return <>
      <rect x="12" y="17" width="90" height="80" rx="12" fill={teal}/>
      <rect x="19" y="41" width="76" height="49" rx="6" fill={paper}/>
      <path d="M32 12V26M81 12V26" stroke="#234266" strokeWidth="10" strokeLinecap="round"/>
      <path className="art-check" d="M28 62L40 74L59 51" stroke="#009569" strokeWidth="8" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
      {rupee(paint,91,74,26)}
    </>
    case 'offcycle': return <>
      <circle cx="60" cy="56" r="46" fill={purple}/>
      <path className="art-float" d="M59 13L26 63H51L43 99L87 43H63L77 13Z" stroke="#fff4ad" strokeWidth="3" fill={gold}/>
      {rupee(paint,93,76,25)}
    </>
    case 'payrollSetup': return <>
      <rect x="15" y="9" width="78" height="96" rx="10" fill={navy}/>
      <rect x="22" y="16" width="64" height="26" rx="5" fill={paper}/>
      {[54,72,90].map(y=><path key={y} d={`M27 ${y}h12m8 0h12m8 0h12`} stroke="#91eaff" strokeWidth="10"/>)}
      <g className="art-turn">
        <g transform="translate(92 64)" fill={blue}>
          {[0,45,90,135].map(a=><rect key={a} x="-7" y="-32" width="14" height="64" rx="4" transform={`rotate(${a})`}/>)}
          <circle r="25"/><circle r="13" fill={paper}/><circle r="8" fill={navy}/>
        </g>
      </g>
    </>
    case 'ledger':
    case 'spreadsheet': return <>
      <rect x="27" y="8" width="85" height="96" rx="10" fill={icon==='ledger'?blue:green}/>
      <path d="M36 30H104M36 51H104M36 72H104M36 91H104M67 19V93M85 19V93" stroke="#effff1" strokeWidth="4"/>
      <g className="art-float"><rect x="7" y="32" width="53" height="53" rx="8" fill={icon==='ledger'?navy:teal}/>
        <path d={icon==='ledger'?'M20 49H46M20 63H39':'M22 45L45 72M45 45L22 72'} stroke="white" strokeWidth="7" strokeLinecap="round"/></g>
    </>
    case 'approvals': return <>
      <rect x="10" y="70" width="108" height="29" rx="10" fill={blue}/>
      <path d="M23 74Q22 52 50 51L41 29Q38 7 64 7T87 29L78 51Q106 52 105 74Z" fill={teal} className="art-float"/>
      <path d="M33 87H96" stroke="#fff" strokeWidth="6" strokeLinecap="round"/>
    </>
    case 'contract':
    case 'mail': return <>
      <rect x="8" y="29" width="112" height="67" rx="12" fill={icon==='mail'?blue:purple}/>
      <path d="M13 35L64 74L115 35Z" fill={paper}/>
      <circle className="art-float" cx="90" cy="36" r="21" fill={icon==='mail'?coral:gold}/>
    </>
    case 'bank': return <>
      <path d="M9 32L64 6L119 32V41H9Z" fill={blue}/>
      <path d="M26 45V84M51 45V84M77 45V84M102 45V84" stroke="#3565a3" strokeWidth="13"/>
      <rect x="10" y="86" width="108" height="12" rx="4" fill={navy}/>
      <g className="art-float">{rupee(paint,88,68,27)}</g>
    </>
    case 'org': return <>
      <rect x="13" y="42" width="101" height="55" rx="7" fill={teal}/>
      <rect x="34" y="10" width="60" height="87" rx="6" fill={blue}/>
      {[0,1,2].map(row => <g key={row} transform={`translate(43 ${21+17*row})`}>
        <path d="M0 0H10M16 0H26M32 0H42" stroke="#f4fcff" strokeWidth="9"/>
      </g>)}
      <rect x="52" y="71" width="24" height="26" rx="3" fill={paper}/>
      <path d="M10 97H118" stroke="#15558a" strokeWidth="7" strokeLinecap="round"/>
      <g className="art-float"><circle cx="94" cy="29" r="19" fill={gold}/>
        <path d="M85 29L91 35L103 22" stroke="white" strokeWidth="6" strokeLinecap="round" fill="none"/></g>
    </>
    case 'location': return <>
      <path d="M12 64L44 55L82 66L112 55L120 95L83 104L43 94L7 103Z" fill={green}/>
      <path d="M44 55L82 66L83 104L43 94Z" fill={teal}/>
      <path d="M13 83L46 74L79 88L114 74" stroke="#fff" strokeWidth="6" fill="none"/>
      <g className="art-float"><path d="M64 85Q31 52 31 36A33 33 0 1 1 97 36Q97 54 64 85" fill={coral}/>
        <circle cx="64" cy="36" r="14" fill={paper}/></g>
    </>
    case 'bell':
    case 'notification': return <>
      <circle cx="64" cy="86" r="15" fill={coral}/>
      <g className="art-scan"><circle cx="64" cy="18" r="11" fill={gold}/>
        <path d="M19 77Q31 66 31 45A33 33 0 0 1 97 45Q97 66 109 77Q114 89 100 89H28Q14 89 19 77" fill={gold}/>
        <circle cx="96" cy="26" r="18" fill={coral} stroke="white" strokeWidth="4"/></g>
    </>
    case 'history': return <>
      <circle cx="64" cy="56" r="47" fill={blue}/><circle cx="64" cy="56" r="37" fill={paper}/>
      <path d="M64 56L48 69" stroke="#23487e" strokeWidth="9" strokeLinecap="round"/>
      <g className="art-turn"><circle cx="64" cy="56" r="31" fill="transparent"/><path d="M64 56V30" stroke="#0076ce" strokeWidth="8" strokeLinecap="round"/></g>
      <circle cx="64" cy="56" r="7" fill={coral}/>
    </>
    case 'server':
    case 'api': return <>
      {[0,1,2].map(i => <g key={i} transform={`translate(17 ${11+32*i})`}>
        <rect width="94" height="27" rx="8" fill={i === 0 ? blue : navy}/>
        <circle cx="14" cy="14" r="5" fill="#72fcd7"/><path d="M57 13H82" stroke="#d5ecff" strokeWidth="5" strokeLinecap="round"/>
      </g>)}
      {icon==='api' && <g className="art-float"><circle cx="91" cy="74" r="29" fill={teal}/>
        <path d="M83 64L73 74L83 84M99 64L109 74L99 84" fill="none" stroke="white" strokeWidth="6" strokeLinecap="round"/></g>}
    </>
    case 'apps':
    case 'component': return <>
      {[blue,teal,purple,gold].map((color,i) => <rect key={i} className={i%2 ? 'art-float' : ''} x={16+i%2*51} y={10+Math.floor(i/2)*49} width="44" height="43" rx="10" fill={color}/>)}
    </>
    case 'trash': return <>
      <path d="M25 32H103L95 90Q94 101 81 101H47Q34 101 33 90Z" fill={coral}/>
      <path d="M52 48V82M76 48V82" stroke="white" strokeWidth="8" strokeLinecap="round"/>
      <g className="art-float"><rect x="17" y="18" width="94" height="14" rx="7" fill={navy}/><rect x="45" y="8" width="38" height="15" rx="7" fill={navy}/></g>
    </>
    case 'user':
    case 'role':
    case 'candidate': return <>
      <g className="art-float"><g transform="translate(64 43) scale(1.45)">{person(paint,icon === 'role' ? 'purple':'blue',navy)}</g></g>
    </>
    case 'billing':
    case 'payslip': return <>
      <path d="M18 7H97V101L84 93L72 101L59 93L46 101L33 93L18 101Z" fill={paper} stroke="#567caa" strokeWidth="3"/>
      <path d="M30 24H78M30 40H63M30 56H49" stroke={icon==='billing'?purple:teal} strokeWidth="8" strokeLinecap="round"/>
      <g className="art-float">{rupee(paint,85,69,31)}</g>
    </>
    case 'tax': return <>
      <rect x="24" y="7" width="80" height="98" rx="12" fill={navy}/>
      <rect x="33" y="16" width="62" height="24" rx="6" fill={paper}/>
      {[0,1,2].map(i => <path key={i} d={`M34 ${53+18*i}h13m10 0h13m10 0h13`} stroke={i===0 ? '#65dcff':'#fff'} strokeWidth="11"/>)}
      <g className="art-float"><circle cx="95" cy="80" r="23" fill={coral}/>
        <path d="M86 91L104 69M86 71V72M104 88V89" stroke="white" strokeWidth="6" strokeLinecap="round"/></g>
    </>
    case 'tasks':
    case 'document':
    case 'check':
    case 'request':
    case 'application':
    case 'template': return <>
      <rect x="24" y="10" width="80" height="93" rx="11" fill={icon==='template'? purple:blue}/>
      <rect x="31" y="17" width="66" height="79" rx="6" fill={paper}/>
      <rect x="45" y="6" width="38" height="19" rx="6" fill={navy}/>
      <path d="M43 40H84M43 55H81M43 70H63" stroke="#79a6db" strokeWidth="8" strokeLinecap="round"/>
      <g className="art-float"><circle cx="92" cy="80" r="24" fill={icon==='tasks'?gold:green}/>
        <path className="art-check" d="M81 80L89 88L104 72" stroke="white" fill="none" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round"/></g>
    </>
    case 'dashboard': return <>
      <path fill={navy} d="M51 80H77L81 95H47Z" />
      <rect x="36" y="93" width="56" height="6" rx="3" fill={blue} />
      <rect x="9" y="17" width="110" height="69" rx="10" fill={navy} />
      <rect x="13" y="21" width="102" height="58" rx="7" fill={paper} />
      <rect x="20" y="30" width="38" height="5" rx="2.5" fill={blue} />
      <path d="M22 42H45" stroke="#b8ceea" strokeWidth="4" strokeLinecap="round" />
      {[13,24,19,32].map((height, i) => <rect key={i} className="art-bar" x={21 + i * 13} y={72 - height}
        width="9" height={height} rx="3" fill={[blue,teal,purple,blue][i]} />)}
      <g className="art-float">
        <circle cx="93" cy="40" r="23" fill="white" />
        <circle cx="93" cy="40" r="16" fill="none" stroke={blue} strokeWidth="11" />
        <path d="M93 24A16 16 0 0 1 109 40" stroke={gold} strokeWidth="11" fill="none" />
        <path d="M109 40A16 16 0 0 1 98 55" stroke={teal} strokeWidth="11" fill="none" />
      </g>
    </>
    case 'settings': return <>
      <g className="art-turn">
        <g transform="translate(57 52)" fill={blue}>
          {Array.from({ length: 8 }, (_, i) => <rect key={i} x="-10" y="-45" width="20" height="23" rx="5" transform={`rotate(${45 * i})`} />)}
          <circle r="37" /><circle r="27" fill={navy} /><circle r="22" fill={paper} /><circle r="14" fill={blue} />
        </g>
      </g>
      <g className="art-float">
        <rect x="56" y="58" width="61" height="40" rx="10" fill={paper} stroke="#ffffff" strokeWidth="2" />
        <path d="M66 72H107M66 85H107" stroke={navy} strokeLinecap="round" strokeWidth="4" />
        <circle className="art-slide" cx="78" cy="72" r="7" fill={teal} />
        <circle className="art-slide art-reverse" cx="95" cy="85" r="7" fill={blue} />
      </g>
    </>
    case 'onboarding':
    case 'talent':
    case 'employees': return <>
      <g transform="translate(29 45) scale(.85)">{person(paint,'blue',navy)}</g>
      <g transform="translate(99 45) scale(.85)">{person(paint,'purple','#613647')}</g>
      <g className="art-float"><g transform="translate(64 46) scale(1.26)">{person(paint,'teal',navy)}</g></g>
      <circle cx="93" cy="83" r="16" fill={green} stroke="white" strokeWidth="3" />
      <path className="art-check" d="M86 83L91 88L101 77" stroke="white" strokeLinecap="round" strokeLinejoin="round" strokeWidth="4" fill="none" />
    </>
    case 'attendance':
    case 'holiday':
    case 'calendar': return <>
      <rect x="15" y="18" width="89" height="78" rx="13" fill={gold} />
      <rect x="16" y="19" width="87" height="73" rx="12" fill={paper} />
      <path d="M15 44V31Q15 18 28 18H91Q104 18 104 31V44Z" fill={coral} />
      {[34,85].map(x => <rect key={x} x={x} y="10" width="8" height="21" rx="4" fill={navy} />)}
      {Array.from({length: 8}, (_, i) => <rect key={i} x={26 + i % 4 * 18} y={52 + Math.floor(i / 4) * 17} width="12" height="11" rx="3" fill={i === 1 ? coral : '#9cb9dd'} />)}
      <circle cx="93" cy="77" r="24" fill={blue} />
      <circle cx="93" cy="77" r="18" fill={paper} />
      <path d="M93 77L102 81" stroke="#264676" strokeWidth="4" strokeLinecap="round" />
      <g className="art-turn"><circle cx="93" cy="77" r="14" fill="transparent" /><path d="M93 77V65" stroke="#264676" strokeWidth="4" strokeLinecap="round" /></g>
      <circle cx="93" cy="77" r="3" fill={coral} />
    </>
    case 'money':
    case 'payruns': return <>
      <rect x="13" y="31" width="93" height="63" rx="12" fill={teal} />
      <g transform="rotate(-12 56 41)">
        <rect x="22" y="16" width="70" height="50" rx="5" fill={green} />
        <rect x="31" y="13" width="65" height="48" rx="5" fill={paper} />
        <path d="M41 24H61M41 33H85M41 42H74" stroke="#78abd3" strokeWidth="4" strokeLinecap="round" />
      </g>
      <path d="M13 43Q15 48 25 48H98Q108 48 108 58V86Q108 96 96 96H25Q13 96 13 84Z" fill={teal} />
      <path d="M24 87H64" stroke="#d3fff4" strokeWidth="2" opacity=".8" strokeDasharray="4 4" />
      <rect x="72" y="60" width="40" height="21" rx="8" fill={navy} />
      <circle cx="83" cy="70" r="4" fill={gold} />
      <g className="art-float">
        <circle cx="90" cy="35" r="25" fill="#de8115" />
        <circle cx="90" cy="33" r="24" fill={gold} stroke="#fff4c5" strokeWidth="2" />
        <circle cx="90" cy="33" r="19" fill="none" stroke="#e88816" strokeWidth="1.5" />
        <path d="M82 23H98M82 29H98M85 23C96 23 96 35 85 35H83L94 45" fill="none" stroke="#995015" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </>
    case 'resume':
    case 'job': return <>
      <g transform="rotate(-8 57 54)">
        <rect x="22" y="11" width="75" height="89" rx="10" fill={purple} />
        <rect x="27" y="16" width="65" height="78" rx="7" fill={paper} />
        <rect x="44" y="7" width="32" height="14" rx="5" fill={navy} />
        <g transform="translate(56 41) scale(.55)">{person(paint,'purple',navy)}</g>
        <path d="M39 72H75M39 81H61" stroke="#a591e8" strokeWidth="5" strokeLinecap="round" />
      </g>
      <g className="art-scan">
        <path d="M94 75L111 94" stroke="#4c328a" strokeWidth="12" strokeLinecap="round" />
        <circle cx="83" cy="62" r="20" fill="#84eaffaa" stroke={purple} strokeWidth="7" />
        <path d="M71 62Q72 52 81 51" fill="none" stroke="white" strokeWidth="4" strokeLinecap="round" />
      </g>
    </>
    case 'shield':
    case 'security': return <>
      <path d="M64 7Q87 21 109 22V48Q109 83 64 103Q19 83 19 48V22Q41 21 64 7" fill={navy} />
      <path d="M64 12Q85 24 104 26V48Q104 79 64 97Q24 79 24 48V26Q43 24 64 12" fill={blue} stroke="#ddfaff" strokeWidth="2" />
      <path d="M64 13V96Q24 79 24 48V26Q43 24 64 13" fill="#fff" opacity=".2" />
      <g className="art-float">
        <path d="M50 51V41A14 14 0 0 1 78 41V51" fill="none" stroke={paper} strokeWidth="8" />
        <rect x="41" y="45" width="46" height="34" rx="8" fill={gold} />
        <circle cx="64" cy="60" r="6" fill={navy} /><path d="M64 60V68" stroke="#193465" strokeWidth="5" strokeLinecap="round" />
      </g>
    </>
    case 'pipeline':
    case 'workflow': return <>
      <path d="M30 72V41H96V76" stroke="#5368ac" strokeWidth="6" strokeLinejoin="round" fill="none" />
      <path className="art-flow" d="M30 72V41H96V76" stroke="#cceaff" strokeWidth="4" fill="none" strokeDasharray="6 7" />
      <rect x="43" y="9" width="42" height="38" rx="11" fill={purple} />
      <path d="M56 23H72M56 32H67" stroke="white" strokeWidth="4" strokeLinecap="round" />
      <rect x="10" y="59" width="41" height="39" rx="11" fill={blue} />
      <path d="M24 78H37M30 72L37 78L30 85" stroke="white" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <rect x="76" y="59" width="41" height="39" rx="11" fill={teal} />
      <path className="art-check" d="M87 79L94 86L106 71" stroke="white" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </>
    default: return <>
      <rect x="20" y="13" width="80" height="86" rx="10" transform="rotate(-7 60 56)" fill={teal} />
      <path d="M35 9H81L104 32V89Q104 99 94 99H35Q25 99 25 89V19Q25 9 35 9" fill={paper} stroke="white" strokeWidth="1.5" />
      <path d="M81 9V24Q81 32 89 32H104Z" fill={blue} />
      <path d="M36 24H61M36 33H51" stroke="#92b6d6" strokeWidth="5" strokeLinecap="round" />
      {[21,32,27,43].map((height,i) => <rect key={i} className="art-bar" x={36 + i * 15} y={88 - height}
        width="11" height={height} rx="3" fill={[purple,blue,teal,green][i]} />)}
      <path d="M37 57L56 43L71 49L95 33M85 33H95V43" fill="none" stroke="#085c89" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </>
  }
}

// Repeated table actions share a single set of shapes and paint definitions per table.
export function ArtworkSymbols({ id, icons }: { id: string; icons: readonly ArtworkName[] }) {
  const paint: Paint = name => `url(#${id}-${name})`
  return <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
    <defs>
      <PaintDefinitions id={id} />
      {icons.map(icon => <symbol key={icon} id={`${id}-${icon}`} viewBox="0 0 128 112">{illustration(icon, paint)}</symbol>)}
    </defs>
  </svg>
}

function PaintDefinitions({ id }: { id: string }) {
  return <>{Object.entries(colors).map(([name, [light, mid, deep]]) =>
    <linearGradient id={`${id}-${name}`} key={name} x1="15%" y1="0%" x2="80%" y2="100%">
      <stop stopColor={light} /><stop offset=".58" stopColor={mid} /><stop offset="1" stopColor={deep} />
    </linearGradient>)}</>
}

// Per-instance paint IDs keep gradients local when the drawer and grid coexist.
export default function ModuleArtwork({ icon, compact = false }: { icon: ArtworkName; compact?: boolean }) {
  const id = useId()
  const paint: Paint = name => `url(#${id}-${name})`
  return <svg className={compact ? "module-artwork ui-icon" : "module-artwork"} viewBox="0 0 128 112" aria-hidden="true" focusable="false">
    <defs><PaintDefinitions id={id} /></defs>
    {illustration(icon, paint)}
  </svg>
}
