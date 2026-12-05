import React,{useEffect,useMemo,useState} from 'react'
import {supabase} from '../../lib/supabaseClient'
import {rupiah,format} from '../../lib/constants'
import {distributionRows,validateTransfer} from './compactLogic'

export default function CompactHandoverPage({rows={},refresh,say}){
 const [transfers,setTransfers]=useState([]),[ready,setReady]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[q,setQ]=useState(''),[filter,setFilter]=useState('remaining'),[target,setTarget]=useState(null)
 async function load(){setLoading(true);setError('');try{const r=await supabase.from('ops_transfers').select('*').order('created_at',{ascending:false});if(r.error){setReady(false);setError('Pencatatan stok dan serah terima baru belum aktif di database. Penyimpanan diblokir; data lama tetap utuh.');return}setTransfers(r.data||[]);setReady(true)}catch(e){setReady(false);setError('Tidak dapat memeriksa ledger: '+e.message)}finally{setLoading(false)}}
 useEffect(()=>{load()},[rows.receivings,rows.receiving_items])
 const all=useMemo(()=>distributionRows({receivings:rows.receivings,receivingItems:rows.receiving_items,prItems:rows.pr_items,requests:rows.requests,projects:rows.projects,handovers:rows.handovers,transfers}),[rows,transfers])
 const list=all.filter(r=>(filter!=='remaining'||r.legacy||r.remaining>0)&&[r.item_name,r.projectName,r.prNumber,r.invoiceNo].some(x=>String(x||'').toLowerCase().includes(q.toLowerCase())))
 async function saved(){setTarget(null);await load();refresh?.()}
 return <div className="ops-container compact-handover" data-testid="compact-handover"><div className="purchase-toolbar"><div className="purchase-filters"><input aria-label="Cari barang serah terima" type="search" placeholder="Cari barang, PR, proyek…" value={q} onChange={e=>setQ(e.target.value)}/><select aria-label="Filter serah terima" value={filter} onChange={e=>setFilter(e.target.value)}><option value="remaining">Belum Tuntas</option><option value="all">Semua</option></select></div><button disabled={loading} onClick={()=>setTarget({source:'WAREHOUSE'})}>Ambil dari Gudang</button></div>
 {error&&<p className="compact-flow-warning" role="status">{error}</p>}
 <div className="panel table desktop-table-view"><table className="purchase-table"><thead><tr><th>PR / Proyek</th><th>Barang / Spesifikasi</th><th>Dibeli</th><th>Diserahkan</th><th>Sisa</th><th>Aksi</th></tr></thead><tbody>{list.map(r=><tr key={r.id}><td><b>{r.prNumber}</b><small className="compact-flow-sub">{r.projectName}</small></td><td><b>{r.item_name}</b><details><summary>Detail</summary><div className="compact-flow-detail">Nota: {r.invoiceNo}<br/>{r.legacy?'Distribusi lama: perlu rekonsiliasi, jumlah diserahkan tidak ditebak.':r.events.length?r.events.map(t=><div key={t.id}>{format(t.created_at)} · {t.quantity} {t.unit} → {t.destination==='GUDANG'?'Gudang':t.receiver} {t.destination==='TUKANG'?` · Cost ${rupiah(t.project_cost)}`:''}</div>):'Belum ada penyerahan tercatat.'}</div></details></td><td>{r.bought} {r.unit}</td><td>{r.legacy||!ready?'—':`${r.delivered} ${r.unit||''}`}</td><td><strong className="compact-flow-remaining">{r.legacy||!ready?'Belum terverifikasi':`${r.remaining} ${r.unit||''}`}</strong></td><td><button disabled={loading||r.legacy||(ready&&r.remaining<=0)} onClick={()=>setTarget({source:'PURCHASE',row:r})}>Serahkan</button></td></tr>)}{!list.length&&<tr><td colSpan={6} className="empty">Belum ada barang pembelian untuk diserahkan.</td></tr>}</tbody></table></div>
 <div className="mobile-cards-view">{list.map(r=><div className="mobile-card" key={r.id}><div className="mobile-card-header"><b>{r.item_name}</b></div><div className="mobile-card-body"><small>{r.prNumber} · {r.projectName}</small><p>Dibeli {r.bought} {r.unit}</p><strong className="compact-flow-remaining">{r.legacy||!ready?'Sisa belum terverifikasi':`Diserahkan ${r.delivered} · Sisa ${r.remaining} ${r.unit||''}`}</strong></div><div className="mobile-card-actions"><button disabled={loading||r.legacy||(ready&&r.remaining<=0)} onClick={()=>setTarget({source:'PURCHASE',row:r})}>Serahkan</button></div></div>)}</div>
 <details className="compact-flow-detail"><summary>Riwayat serah terima & dokumen lama</summary>
  {(rows.handovers||[]).map(h=><div key={h.id}>{format(h.handover_date)} · {h.received_by||'Penerima belum tercatat'} · {h.diserahkan_at?'Sudah diserahkan':'Belum dikonfirmasi'}</div>)}
  {transfers.filter(t=>t.source==='WAREHOUSE').map(t=><div key={t.id}>
   {format(t.created_at)} · {rows.materials?.find(m=>m.id===t.material_id)?.name||'Stok gudang'} · {t.quantity} {t.unit} → {rows.projects?.find(p=>p.id===t.project_id)?.name||'Proyek'} / {t.receiver} · {rupiah(t.project_cost)}
   <div>ID untuk Bakpau: <code>{t.id}</code></div>
  </div>)}
 </details>
 {target&&<TransferDialog target={target} materials={rows.materials||[]} projects={rows.projects||[]} ready={ready} onClose={()=>setTarget(null)} onSaved={saved} say={say}/>}
 </div>
}
export function TransferDialog({target,materials=[],projects=[],ready,onClose,onSaved,say}){
 const source=target.source,row=target.row,[materialId,setMaterialId]=useState(row?.materialId||''),[quantity,setQuantity]=useState('1'),[destination,setDestination]=useState(source==='WAREHOUSE'?'TUKANG':''),[projectId,setProjectId]=useState(row?.projectId||''),[receiver,setReceiver]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[eventKey]=useState(()=>`ops-${globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)}`)
 const autoMatch=(!row?.materialId&&row?.item_name)?materials.filter(m=>String(m.name||'').trim().toLowerCase()===String(row.item_name||'').trim().toLowerCase()):[]
 const effectiveMaterialId=materialId||(autoMatch.length===1?autoMatch[0].id:'')
 const material=materials.find(m=>m.id===effectiveMaterialId),available=source==='WAREHOUSE'?material?.current_stock:row?.remaining
 async function submit(e){
  e.preventDefault()
  if(!ready){setError('Backend stok/serah terima belum aktif. Tidak ada data yang ditulis.');return}
  const msg=validateTransfer({source,destination,quantity,available,projectId,receiver,materialId:effectiveMaterialId})
  if(msg){setError(msg);return}
  setBusy(true);setError('')
  try {
   const {data,error}=await supabase.rpc('ops_transfer_apply',{p_event_key:eventKey,p_source:source,p_receiving_item_id:row?.id||null,p_material_id:effectiveMaterialId||null,p_destination:destination,p_quantity:Number(quantity),p_project_id:destination==='TUKANG'?projectId:null,p_receiver:destination==='TUKANG'?receiver.trim():null})
   if(error||!data?.ok){setError(error?.message||data?.error||'Penyimpanan ditolak.');return}
   const check=await supabase.from('ops_transfers').select('id,event_key').eq('event_key',eventKey).single()
   if(check.error||!check.data){setError('Penyimpanan belum dapat diverifikasi. Jangan buat transaksi baru; coba konfirmasi kembali dengan formulir ini.');return}
   say?.(source==='WAREHOUSE'
    ? `Stok keluar tercatat. Kirim ID dari Riwayat ke Bakpau untuk pencatatan Finance.`
    : destination==='GUDANG'?'Barang masuk stok gudang.':'Serah terima barang tercatat.')
   onSaved?.()
  } catch(e){setError(e.message)} finally{setBusy(false)}
 }
 return <div className="modal" role="dialog" aria-modal="true" aria-label={source==='WAREHOUSE'?'Ambil dari Gudang':'Serahkan Barang'}><form className="dialog" onSubmit={submit}><div className="dialoghead"><h2>{source==='WAREHOUSE'?'Ambil dari Gudang':'Serahkan Barang'}</h2><button type="button" className="icon" disabled={busy} onClick={onClose} aria-label="Tutup">×</button></div>{row&&<b>{row.item_name}</b>}{source==='WAREHOUSE'?<label>Material<select required value={materialId} onChange={e=>setMaterialId(e.target.value)}><option value="">Pilih material</option>{materials.map(m=><option key={m.id} value={m.id}>{m.name} · stok {m.current_stock??'belum tercatat'} {m.satuan||m.unit||''}</option>)}</select></label>:destination==='GUDANG'&&(effectiveMaterialId?<p className="compact-flow-sub">Material: <b>{material?.name||row.item_name}</b> {row?.materialId?'(dari PR)':'(cocok nama)'}</p>:<label>Material<select required value={materialId} onChange={e=>setMaterialId(e.target.value)}><option value="">Pilih material</option>{materials.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>)}<label>Jumlah <small>· tersedia {available??'—'} {row?.unit||material?.satuan||''}</small><input required type="number" min="0.001" step="any" inputMode="decimal" max={available??undefined} value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>{source==='PURCHASE'&&<label>Tujuan<select required value={destination} onChange={e=>setDestination(e.target.value)}><option value="">Pilih tujuan</option><option value="GUDANG">Gudang</option><option value="TUKANG">Tukang</option></select></label>}{destination==='TUKANG'&&<>{row?.projectId?<p className="compact-flow-sub">Proyek: <b>{projects.find(p=>p.id===row.projectId)?.name||row.projectName||'—'}</b> (dari PR)</p>:<label>Proyek<select required value={projectId} onChange={e=>setProjectId(e.target.value)}><option value="">Pilih proyek</option>{projects.filter(p=>p.status!=='DONE').map(p=><option value={p.id} key={p.id}>{p.kode?`[${p.kode}] `:''}{p.name}</option>)}</select></label>}<label>Penerima / Tukang<input required value={receiver} onChange={e=>setReceiver(e.target.value)}/></label></>}{!ready&&<p className="compact-flow-warning">Backend belum aktif. Form dapat diperiksa, tetapi belum dapat disimpan.</p>}{error&&<p role="alert" className="compact-flow-warning">{error}</p>}<div className="actions"><button type="button" className="outline" disabled={busy} onClick={onClose}>Batal</button><button disabled={busy||!ready}>{busy?'Menyimpan…':'Konfirmasi Serah Terima'}</button></div></form></div>
}
